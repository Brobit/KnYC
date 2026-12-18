// Keeps the analyses going whatever the screen (#57). It lives as long as the app: at start it
// reads the job registry, goes on with jobs the app was closed in the middle of, and schedules
// paused ones for when the usage limit resets. Screens read its snapshot and get updates live.
import {
  AiClient,
  answerQuestion,
  analysisPaths,
  buildUnits,
  FileCache,
  explainFailure,
  generateHint,
  checkSources,
  generateLesson,
  joinPath,
  JobRegistry,
  loadAnalysis,
  loadStepChecks,
  profileFor,
  profileForTrack,
  toolchainOf,
  projectDocument,
  referenceFiles,
  stepChanges,
  stepTags,
  trackSplitFor,
  unitsForTrack,
  jobStages,
  loadAnalysisSoFar,
  loadPathSoFar,
  newAnalysisJob,
  runJob,
  type AiProvider,
  type AnalysisInput,
  type AnalysisResult,
  type Host,
  type Job,
  type ChatInput,
  type ExplainInput,
  type FileChange,
  type HintInput,
  type LearningPath,
  type Lesson,
  type PreparedStepChecks,
  type PathChoice,
  type Settings,
  type StageDefinition,
  type WorkspaceStart,
  withPathChoice,
} from "@knyc/core";

/** What a job saved so far: the analysis results, and the path once one is chosen. */
export type JobResults = Partial<AnalysisResult> & { path?: LearningPath };

export interface JobManagerDependencies {
  host: Host;
  /** The KnYC data folder (`<app data>`); sandboxes, caches and the job registry go there. */
  dataDir: () => Promise<string>;
  /** settings.roles when a job (re)starts, so a model changed in Settings applies next time. */
  roles: () => Settings["roles"];
  /** The AI provider for one run; aborting `signal` must stop its calls. */
  provider: (signal: AbortSignal) => AiProvider;
  /** UI checks (#89): the app passes {} (its own Chromium folder); without it, none. */
  ui?: { browsers?: string };
  /** For tests: other stages than the analysis and path ones. */
  stages?: (job: Job, signal: AbortSignal) => StageDefinition[];
  now?: () => Date;
  newId?: () => string;
}

type Listener = () => void;

/** Jobs that need nothing from the learner to go on. */
const unfinished = (job: Job) => job.status === "running" || job.status === "paused";

export class JobManager {
  private readonly deps: JobManagerDependencies;
  private registry: JobRegistry | null = null;
  private jobs = new Map<string, Job>();
  private snapshot: Job[] = [];
  private readonly running = new Map<string, { controller: AbortController; done: Promise<Job> }>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly listeners = new Set<Listener>();
  private ready: Promise<void> | null = null;

  constructor(deps: JobManagerDependencies) {
    this.deps = deps;
  }

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Every known job, oldest first. */
  getSnapshot = () => this.snapshot;

  /** Loads the registry and picks up where the app stopped. Safe to call more than once. */
  init(): Promise<void> {
    this.ready ??= (async () => {
      this.registry = new JobRegistry(this.deps.host, await this.deps.dataDir());
      for (const job of await this.registry.list()) this.set(job);
      for (const job of this.snapshot) {
        if (job.status === "running") this.start(job);
        else if (job.status === "paused") this.schedule(job);
      }
    })();
    return this.ready;
  }

  /** Registers and starts an analysis of `input.source`. */
  async startAnalysis(input: AnalysisInput): Promise<Job> {
    await this.init();
    const job = newAnalysisJob(input, {
      id: this.deps.newId?.() ?? `analysis-${Date.now().toString(36)}`,
      dataDir: await this.deps.dataDir(),
      now: this.now(),
    });
    await this.registry!.add(job);
    this.set(job);
    this.start(job);
    return job;
  }

  /**
   * Goes on with the path the learner chose (#61): plan, timeline, then checks step by step. A
   * running job is stopped first; choosing another path starts the path stages over.
   */
  async choosePath(id: string, choice: PathChoice): Promise<Job> {
    await this.cancel(id);
    const job = this.jobs.get(id);
    if (!job) throw new Error(`no analysis ${id}`);
    if (job.stages.some((s) => s.id === "summaries" && s.status !== "done")) throw new Error("the analysis isn't finished");
    const chosen = withPathChoice(job, choice);
    await this.save(chosen);
    this.start(chosen);
    return chosen;
  }

  /** Starts a paused, failed or cancelled job again from its first unfinished stage. */
  resume(id: string): void {
    const job = this.jobs.get(id);
    if (job && !this.running.has(id) && job.status !== "done") this.start(job);
  }

  /** Stops the job: its AI calls are killed, the stage in progress starts over on resume. */
  async cancel(id: string): Promise<void> {
    this.clearTimer(id);
    const run = this.running.get(id);
    if (run) {
      run.controller.abort();
      await run.done;
      return;
    }
    const job = this.jobs.get(id);
    if (job && unfinished(job)) await this.save({ ...job, status: "cancelled", resumeAt: undefined, reason: undefined });
  }

  /** Cancels the job if needed and forgets it (its cached results stay). */
  async remove(id: string): Promise<void> {
    await this.cancel(id);
    await this.registry?.remove(id);
    this.jobs.delete(id);
    this.publish();
  }

  /** What the job's finished stages saved (scan, graph, summaries, the path), for the analysis screens. */
  async results(job: Job): Promise<JobResults> {
    const [analysis, path] = await Promise.all([loadAnalysisSoFar(this.deps.host, job.cacheDir), loadPathSoFar(this.deps.host, job)]);
    return { ...analysis, path };
  }

  /** What a new workspace for the job's path starts from (#62): project.json, the path, R₀. */
  async learningStart(job: Job): Promise<WorkspaceStart> {
    const path = await loadPathSoFar(this.deps.host, job);
    if (!job.choice || !path) throw new Error("the path isn't prepared yet");
    const { scan, graph } = await loadAnalysisSoFar(this.deps.host, job.cacheDir);
    if (!scan || !graph) throw new Error("the analysis results are missing");
    const { workDir, before } = await stepTags(this.deps.host, job, path.steps[0]!.id);
    // The track's own units (#86): the saved split, or the profiles' rules for an older path.
    const units = unitsForTrack(buildUnits(graph), await trackSplitFor(this.deps.host, job.cacheDir, { scan, graph }), job.choice.track);
    return {
      project: projectDocument({ path: job.input.source, hash: job.input.sourceHash, name: job.input.name }, scan, units, job.choice.track, this.now()),
      path,
      setup: await referenceFiles(this.deps.host, workDir, before),
      now: this.now(),
      // Other tracks' code that uses this track's units, released step by step (#120).
      held: [...(units.held?.byFile.keys() ?? [])],
    };
  }

  /** A step's checks once the job has prepared them. */
  stepChecks(job: Job, stepId: string): Promise<PreparedStepChecks | undefined> {
    return loadStepChecks(this.deps.host, job, stepId);
  }

  /** The project's own test files, from the sandbox (checks that run its suite need them). */
  async testFiles(job: Job): Promise<Map<string, string>> {
    const { graph } = await loadAnalysisSoFar(this.deps.host, job.cacheDir);
    const sandbox = analysisPaths(job.cacheDir).sandbox;
    const files = new Map<string, string>();
    for (const file of graph?.files.filter((f) => f.test) ?? []) files.set(file.path, await this.deps.host.readFile(joinPath(sandbox, file.path)));
    return files;
  }

  /** Writes the lesson of a step (design/02 ⑨): from the summaries and the original's change. */
  async lesson(job: Job, stepId: string): Promise<Lesson> {
    const { client, input, roles } = await this.teaching(job, stepId);
    return generateLesson(client, input, { model: roles.lessons, now: this.now() });
  }

  /** Writes hint `level` of a step (#63) from the learner's files, the failures and the hints before. */
  async hint(job: Job, stepId: string, request: Pick<HintInput, "level" | "earlier" | "learnerFiles" | "failures">): Promise<string> {
    const { client, input } = await this.teaching(job, stepId);
    return generateHint(client, { ...input, ...request });
  }

  /** Explains why a check fails (#64), from the real error and the learner's code. */
  async explain(job: Job, stepId: string, request: Pick<ExplainInput, "check" | "failure" | "learnerFiles">): Promise<string> {
    const { client, input } = await this.teaching(job, stepId);
    return explainFailure(client, { ...input, ...request });
  }

  /** Answers a question in the step chat (#64). */
  async chat(job: Job, stepId: string, request: Pick<ChatInput, "lesson" | "learnerFiles" | "history" | "question">): Promise<string> {
    const { client, input } = await this.teaching(job, stepId);
    return answerQuestion(client, { ...input, ...request });
  }

  /** What the original changes in a step, file by file (Reveal original, design/04 §7a). */
  async stepChanges(job: Job, stepId: string): Promise<FileChange[]> {
    const { workDir, before, after } = await stepTags(this.deps.host, job, stepId);
    return stepChanges(this.deps.host, workDir, before, after);
  }

  /** What lessons and hints start from: the path, the summaries, the original's change, a client. */
  private async teaching(job: Job, stepId: string) {
    const path = await loadPathSoFar(this.deps.host, job);
    if (!path) throw new Error("the path isn't prepared yet");
    const { summaries, scan } = await loadAnalysis(this.deps.host, job.cacheDir);
    const { workDir, before, after } = await stepTags(this.deps.host, job, stepId);
    const diff = await this.deps.host.git(workDir, ["diff", before, after]);
    const prepared = await loadStepChecks(this.deps.host, job, stepId);
    // The checks' code is extra context: a lesson doesn't fail when the project's tests can't be read.
    const testFiles = prepared?.checks.some((c) => c.origin === "repo") ? await this.testFiles(job).catch(() => new Map<string, string>()) : new Map<string, string>();
    const checks = prepared ? checkSources(prepared.checks, prepared.files, testFiles) : [];
    const roles = this.deps.roles();
    const client = new AiClient({
      providers: [this.deps.provider(new AbortController().signal)],
      roles,
      cache: new FileCache(this.deps.host, analysisPaths(job.cacheDir).aiCache),
    });
    // The track's own profile (#136): EF Core's notes on aspnet-notes' database track, not ASP.NET Core's.
    const frameworks = scan.frameworks.map((f) => f.profileId);
    const profile = job.choice ? profileForTrack(frameworks, job.choice.track) : profileFor(frameworks);
    const toolchain = toolchainOf(scan);
    return { client, roles, input: { projectName: job.input.name, path, stepId, summaries, diff, checks, profile, ...(toolchain ? { toolchain } : {}) } };
  }

  /** The run in progress, for tests and for waiting on a job. */
  whenSettled(id: string): Promise<Job | undefined> {
    return this.running.get(id)?.done ?? Promise.resolve(this.jobs.get(id));
  }

  private now() {
    return this.deps.now?.() ?? new Date();
  }

  private start(job: Job) {
    this.clearTimer(job.id);
    const controller = new AbortController();
    const signal = controller.signal;
    const stages =
      this.deps.stages?.(job, signal) ?? jobStages(job, { host: this.deps.host, provider: this.deps.provider, roles: this.deps.roles(), ...(this.deps.ui ? { ui: this.deps.ui } : {}) });
    const done = runJob(job, {
      host: this.deps.host,
      statePath: this.registry!.statePath(job.id),
      stages,
      signal,
      now: () => this.now(),
      onEvent: (event) => this.set(event.job),
    })
      .catch(async (error: unknown) => {
        // The runner itself failed (the state couldn't be saved): report it on the job.
        const failed: Job = { ...(this.jobs.get(job.id) ?? job), status: "failed", reason: String(error) };
        this.set(failed);
        return failed;
      })
      .then((final) => {
        this.running.delete(job.id);
        if (final.status === "paused") this.schedule(final);
        return final;
      });
    this.running.set(job.id, { controller, done });
  }

  /** Paused on a usage limit: try again when it resets. */
  private schedule(job: Job) {
    this.clearTimer(job.id);
    const at = job.resumeAt ? Date.parse(job.resumeAt) : this.now().getTime();
    const delay = Math.max(0, at - this.now().getTime());
    this.timers.set(
      job.id,
      setTimeout(() => {
        this.timers.delete(job.id);
        const latest = this.jobs.get(job.id);
        if (latest?.status === "paused") this.start(latest);
      }, delay),
    );
  }

  private clearTimer(id: string) {
    const timer = this.timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(id);
  }

  private async save(job: Job) {
    const saved = { ...job, updatedAt: this.now().toISOString() };
    await this.deps.host.writeFile(this.registry!.statePath(job.id), JSON.stringify(saved, null, 2));
    this.set(saved);
  }

  private set(job: Job) {
    this.jobs.set(job.id, job);
    this.publish();
  }

  private publish() {
    this.snapshot = [...this.jobs.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const listener of this.listeners) listener();
  }
}
