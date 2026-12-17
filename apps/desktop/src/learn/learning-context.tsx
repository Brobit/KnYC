// The learning state of the open workspace (#62): which path and step the learner is on (from
// `.knyc/`), the step's checks and their last results, its lesson, the help ladder (#63), and
// moving on: snapshots, next step, skip (#65).
// While the job still prepares later steps (design/02 D5), their checks are copied into `.knyc/`
// as they become ready.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  appendRuns,
  knycPaths,
  latestRuns,
  learningPath,
  lesson as lessonSchema,
  pathIdFor,
  project as projectSchema,
  PROJECT_FILE,
  readProgress,
  runStepChecks,
  startWorkspace,
  releasedByStep,
  restoreKept,
  storedTestFiles,
  syncPreparedSteps,
  withCheckAttempt,
  filesForSkip,
  nextStepOf,
  stepsSkippedBy,
  withChat,
  withCurrentStep,
  withPathComplete,
  withSkipped,
  withSnapshot,
  withTimeSpent,
  withHint,
  withHintUsed,
  withReveal,
  installedInContainer,
  dockerImageFor,
  workspaceStepChecks,
  writeProgress,
  type Check,
  type CheckRun,
  type Job,
  type LearningPath,
  type Lesson,
  type FileChange,
  type HintLevel,
  type LearnerFiles,
  type Progress,
  type StepProgress,
  type Project,
} from "@knyc/core";
import { useOptionalJobs } from "@/jobs/jobs-context";
import { useSettings } from "@/lib/settings";
import { useWorkspace } from "@/workspace/workspace-context";
import { checkRunFor, dockerCheckFor, httpCheckFor, uiCheckFor, readForAiFor, snapshotFor, workspaceFiles, type ReadForAi, type RunCheckCommand, type TakeSnapshot } from "./learn-backend";

/** Time on a step is added in these ticks. */
const TIME_TICK_MS = 60_000;

/** What Reveal original shows: the original's change for the step, and the learner's files. */
export interface Reveal {
  changes: FileChange[];
  mine: LearnerFiles;
}

export type LessonState = { status: "loading" } | { status: "ready"; lesson: Lesson } | { status: "error"; message: string } | { status: "unavailable" };

interface Learning {
  project: Project;
  path: LearningPath;
  progress: Progress;
}

interface LearningContext {
  /** Null when the open folder isn't a KnYC workspace (or none is open). */
  learning: Learning | null;
  /** The job that prepares this path, while the app knows it. */
  job: Job | undefined;
  stepId: string | null;
  /** The current step's checks; empty while the step is still being prepared. */
  checks: Check[];
  /** The latest result of each check. */
  results: Map<string, CheckRun>;
  /** Checks waiting for their result in the current run. */
  running: Set<string>;
  lesson: LessonState;
  /** The current step in progress.json: attempts, hints used, revealed. */
  stepProgress: StepProgress | undefined;
  /** The hint being written, and why the last one couldn't be. */
  hint: { writing: HintLevel | null; error: string | null };
  runChecks: () => Promise<void>;
  retryLesson: () => void;
  /** Writes hint `level` (the next rung) into the lesson and counts it. */
  takeHint: (level: HintLevel) => Promise<void>;
  /** Counts the reveal and returns the original's changes for the step, with the learner's version. */
  reveal: () => Promise<Reveal>;
  /** Explain this failure / the step chat: what is being answered ("chat" or a check id). */
  help: HelpState;
  /** Explains why a check fails; the answer goes in the step chat. */
  explain: (checkId: string) => Promise<void>;
  ask: (question: string) => Promise<void>;
  /** Goes to the next step (once this one passed), or completes the path. */
  nextStep: () => Promise<void>;
  /** Skips to a later step (null: just this one); the original's code is applied (F3). */
  skipTo: (stepId: string | null) => Promise<void>;
  moving: { busy: boolean; error: string | null };
  /** Creates the workspace of the job's path, on R₀, and opens it. */
  startLearning: (job: Job) => Promise<void>;
}

const Context = createContext<LearningContext | null>(null);

export interface HelpState {
  busy: string | null;
  error: string | null;
}

export function LearningProvider({
  children,
  runCheck,
  readForAi: givenReadForAi,
  snapshot: givenSnapshot,
}: {
  children: ReactNode;
  runCheck?: RunCheckCommand;
  readForAi?: ReadForAi;
  snapshot?: TakeSnapshot;
}) {
  const { t } = useTranslation();
  const { fs, folder, createFolder } = useWorkspace();
  const jobs = useOptionalJobs();
  const files = useMemo(() => workspaceFiles(fs), [fs]);
  const readForAi = useMemo(() => givenReadForAi ?? readForAiFor(fs), [givenReadForAi, fs]);
  const snapshot = useMemo(() => givenSnapshot ?? snapshotFor(), [givenSnapshot]);
  const [learning, setLearning] = useState<Learning | null>(null);
  // Docker mode (#91): checks run in a container with the workspace mounted, Node's or Python's
  // image (#127).
  const { settings } = useSettings();
  const toolchains = learning?.project.toolchains;
  const dockerImage = useMemo(() => (settings.runChecksIn === "docker" ? dockerImageFor(toolchains ?? []) : undefined), [settings.runChecksIn, toolchains]);
  const run = useMemo(() => runCheck ?? checkRunFor(fs, dockerImage), [runCheck, fs, dockerImage]);
  const [checks, setChecks] = useState<Check[]>([]);
  const [results, setResults] = useState<Map<string, CheckRun>>(new Map());
  const [running, setRunning] = useState<Set<string>>(new Set());
  const [lesson, setLesson] = useState<LessonState>({ status: "unavailable" });
  // Bumped to read `.knyc/` again (a new workspace was just written, a step was copied in).
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  const job = learning && jobs?.jobs.find((j) => j.input.sourceHash === learning.project.source.hash && j.choice && pathIdFor(j.choice) === learning.path.id);
  const stepId = learning?.progress.paths[learning.path.id]?.currentStepId ?? null;

  // The workspace's documents.
  useEffect(() => {
    let live = true;
    void (async () => {
      if (!folder || !(await files.exists(PROJECT_FILE))) return null;
      const project = projectSchema.parse(JSON.parse(await files.read(PROJECT_FILE)));
      const progress = await readProgress(files);
      const pathId = progress?.activePathId;
      if (!progress || !pathId) return null;
      const path = learningPath.parse(JSON.parse(await files.read(knycPaths(pathId).path)));
      return { project, path, progress };
    })()
      .catch((error: unknown) => {
        console.error("could not read the workspace's .knyc folder", error);
        return null;
      })
      .then((loaded) => live && setLearning(loaded));
    return () => {
      live = false;
    };
  }, [folder, files, version]);

  // The current step's checks and their last results.
  useEffect(() => {
    if (!learning || !stepId) return;
    let live = true;
    void Promise.all([workspaceStepChecks(files, learning.path, stepId), latestRuns(files, learning.path.id, stepId)]).then(([stepChecks, latest]) => {
      if (!live) return;
      setChecks(stepChecks);
      setResults(latest);
    });
    return () => {
      live = false;
    };
  }, [learning, stepId, files]);

  // Steps the job prepared since: copied into `.knyc/` as they become ready.
  const prepared = job?.stages.find((s) => s.id === "checks")?.progress?.done;
  const syncing = useRef(false);
  useEffect(() => {
    if (!jobs || !job || !learning || syncing.current) return;
    syncing.current = true;
    void jobs
      .results(job)
      .then(async ({ path }) => {
        if (!path) return;
        const added = await syncPreparedSteps(
          files,
          path,
          (id) => jobs.stepChecks(job, id),
          () => jobs.testFiles(job),
        );
        const changed = path.steps.some((s, i) => s.prep !== learning.path.steps[i]?.prep);
        if (added.length > 0 || changed) reload();
      })
      .catch((error: unknown) => console.error("could not copy the prepared steps", error))
      .finally(() => (syncing.current = false));
  }, [jobs, job?.id, job?.status, prepared, learning, files, reload]);

  // The lesson: read when it was written before, else generated once (design/02 D3).
  const [lessonAttempt, setLessonAttempt] = useState(0);
  const lessonFor = useRef<string | null>(null);
  useEffect(() => {
    if (!learning || !stepId) return setLesson({ status: "unavailable" });
    const file = knycPaths(learning.path.id).lesson(stepId);
    // The job can show up after the workspace (the app starting): that is worth another look.
    const key = `${learning.path.id}/${stepId}/${lessonAttempt}/${job ? "job" : "none"}`;
    if (lessonFor.current === key) return;
    lessonFor.current = key;
    let live = true;
    void (async (): Promise<LessonState> => {
      if (await files.exists(file)) return { status: "ready", lesson: lessonSchema.parse(JSON.parse(await files.read(file))) };
      if (!jobs || !job) return { status: "unavailable" };
      setLesson({ status: "loading" });
      const written = await jobs.lesson(job, stepId);
      await files.write(file, `${JSON.stringify(written, null, 2)}\n`);
      return { status: "ready", lesson: written };
    })()
      .catch((error: unknown): LessonState => ({ status: "error", message: error instanceof Error ? error.message : String(error) }))
      .then((state) => {
        if (live) setLesson(state);
        else lessonFor.current = null;
      });
    return () => {
      live = false;
    };
  }, [learning, stepId, job?.id, jobs, files, lessonAttempt]);

  const runChecks = useCallback(async () => {
    if (!learning || !stepId || checks.length === 0 || running.size > 0) return;
    const { path, project } = learning;
    setRunning(new Set(checks.map((c) => c.id)));
    try {
      const runs = await runStepChecks({
        checks,
        pathId: path.id,
        files,
        run,
        commands: project.commands,
        testFiles: await storedTestFiles(files, path.id),
        installed: dockerImage ? installedInContainer(run) : undefined,
        runHttp: httpCheckFor(dockerImage),
        runUi: uiCheckFor(dockerImage),
        runDocker: dockerCheckFor(),
        onResult: (result) => {
          setResults((current) => new Map(current).set(result.checkId, result));
          setRunning((current) => {
            const next = new Set(current);
            next.delete(result.checkId);
            return next;
          });
        },
      });
      await appendRuns(files, path.id, stepId, runs);
      const passed = runs.every((r) => r.status === "pass");
      const progress = (await readProgress(files)) ?? learning.progress;
      let updated = withCheckAttempt(progress, path.id, stepId, passed, new Date());
      // The first time every check passes, the learner's code is saved (design/04 §7: step complete).
      if (passed && !updated.paths[path.id]?.steps[stepId]?.snapshot) {
        const step = path.steps.find((s) => s.id === stepId);
        updated = withSnapshot(updated, path.id, stepId, await snapshot(`${stepId} passed: ${step?.title ?? ""}`));
      }
      await writeProgress(files, updated);
      setLearning((current) => current && { ...current, progress: updated });
    } finally {
      setRunning(new Set());
    }
  }, [learning, stepId, checks, running.size, files, run, snapshot, dockerImage]);

  const stepProgress = learning && stepId ? learning.progress.paths[learning.path.id]?.steps[stepId] : undefined;
  const saveProgress = useCallback(
    async (change: (progress: Progress) => Progress) => {
      if (!learning) return;
      const updated = change((await readProgress(files)) ?? learning.progress);
      await writeProgress(files, updated);
      setLearning((current) => current && { ...current, progress: updated });
    },
    [learning, files],
  );

  /** The step's files as the learner has them (null: not written yet). */
  const learnerFiles = useCallback(
    async (paths: string[]): Promise<LearnerFiles> => {
      const mine: LearnerFiles = new Map();
      for (const path of paths) mine.set(path, (await files.exists(path)) ? await files.read(path).catch(() => null) : null);
      return mine;
    },
    [files],
  );

  const saveLesson = useCallback(
    async (updated: Lesson) => {
      if (!learning || !stepId) return;
      await files.write(knycPaths(learning.path.id).lesson(stepId), `${JSON.stringify(updated, null, 2)}\n`);
      setLesson({ status: "ready", lesson: updated });
    },
    [learning, stepId, files],
  );

  /** The step's files and some text, as they may go to the AI (secret guard, #64). */
  const forAi = useCallback(
    async (texts: string[]) => {
      if (!jobs || !job || !stepId) throw new Error("the analysis this workspace comes from isn't open");
      const changes = await jobs.stepChanges(job, stepId);
      return readForAi(
        changes.map((c) => c.path),
        texts,
      );
    },
    [jobs, job, stepId, readForAi],
  );

  const failureOf = (run: CheckRun) => (run.failures[0]?.message ? `${run.failures[0].message}\n\n${run.output}` : run.output);

  const [hint, setHint] = useState<{ writing: HintLevel | null; error: string | null }>({ writing: null, error: null });
  const takeHint = useCallback(
    async (level: HintLevel) => {
      if (!learning || !stepId || !jobs || !job || lesson.status !== "ready" || hint.writing) return;
      setHint({ writing: level, error: null });
      try {
        const failing = checks.map((c) => ({ check: c, run: results.get(c.id) })).filter(({ run }) => run && run.status !== "pass");
        const { files: learnerFiles, texts } = await forAi(failing.map(({ check, run }) => `${check.label}: ${(run!.failures[0]?.message ?? run!.output).slice(0, 600)}`));
        const text = await jobs.hint(job, stepId, { level, earlier: lesson.lesson.hints, learnerFiles, failures: texts });
        await saveLesson(withHint(lesson.lesson, level, text, new Date()));
        await saveProgress((progress) => withHintUsed(progress, learning.path.id, stepId, level));
        setHint({ writing: null, error: null });
      } catch (error) {
        setHint({ writing: null, error: error instanceof Error ? error.message : String(error) });
      }
    },
    [learning, stepId, jobs, job, lesson, hint.writing, checks, results, forAi, saveLesson, saveProgress],
  );

  // Explain this failure and the step chat (#64): one at a time, kept in the step's chat.
  const [help, setHelp] = useState<HelpState>({ busy: null, error: null });
  const helpWith = useCallback(
    async (busy: string, question: string, answer: () => Promise<string>) => {
      if (lesson.status !== "ready" || help.busy) return;
      setHelp({ busy, error: null });
      try {
        await saveLesson(withChat(lesson.lesson, question, await answer(), new Date()));
        setHelp({ busy: null, error: null });
      } catch (error) {
        setHelp({ busy: null, error: error instanceof Error ? error.message : String(error) });
      }
    },
    [lesson, help.busy, saveLesson],
  );

  const explain = useCallback(
    async (checkId: string) => {
      const check = checks.find((c) => c.id === checkId);
      const run = results.get(checkId);
      if (!jobs || !job || !stepId || !check || !run || run.status === "pass") return;
      await helpWith(checkId, t("lesson.explainQuestion", { check: check.label }), async () => {
        const { files: learnerFiles, texts } = await forAi([failureOf(run)]);
        return jobs.explain(job, stepId, { check: check.label, failure: texts[0]!, learnerFiles });
      });
    },
    [checks, results, jobs, job, stepId, helpWith, forAi, t],
  );

  const ask = useCallback(
    async (question: string) => {
      if (!jobs || !job || !stepId || lesson.status !== "ready" || !question.trim()) return;
      const history = lesson.lesson.chat;
      const explanation = lesson.lesson.explanation;
      await helpWith("chat", question.trim(), async () => {
        const { files: learnerFiles, texts } = await forAi([question.trim()]);
        return jobs.chat(job, stepId, { lesson: explanation, learnerFiles, history, question: texts[0]! });
      });
    },
    [jobs, job, stepId, lesson, helpWith, forAi],
  );

  const reveal = useCallback(async (): Promise<Reveal> => {
    if (!learning || !stepId || !jobs || !job) throw new Error("the original is in the analysis this workspace comes from; open it from Home");
    const changes = await jobs.stepChanges(job, stepId);
    await saveProgress((progress) => withReveal(progress, learning.path.id, stepId));
    return { changes, mine: await learnerFiles(changes.map((c) => c.path)) };
  }, [learning, stepId, jobs, job, saveProgress, learnerFiles]);

  // Moving on (#65): next step once passed, or skipping to a later step (decision F3).
  const [moving, setMoving] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const nextStep = useCallback(async () => {
    if (!learning || !stepId || moving.busy) return;
    const next = nextStepOf(learning.path, stepId);
    // Other tracks' code that uses what this step wrote comes in now (#120).
    if (jobs && job) {
      for (const [file, content] of await releasedByStep(files, learning.path.id, await jobs.stepChanges(job, stepId))) {
        if (content === null) await files.remove(file).catch(() => {});
        else await files.write(file, content);
      }
    }
    if (!next) await restoreKept(files, learning.path.id);
    await saveProgress((progress) => (next ? withCurrentStep(progress, learning.path.id, next.id, new Date()) : withPathComplete(progress, learning.path.id, new Date())));
  }, [learning, stepId, moving.busy, saveProgress, jobs, job, files]);

  const skipTo = useCallback(
    async (targetId: string | null) => {
      if (!learning || !stepId || !jobs || !job || moving.busy) return;
      const { path } = learning;
      // null: skip the current step only (to the next one, or to the end of the path).
      const target = targetId ?? nextStepOf(path, stepId)?.id ?? null;
      const skipped = target ? stepsSkippedBy(path, stepId, target) : [stepId];
      if (skipped.length === 0) return;
      setMoving({ busy: true, error: null });
      try {
        const passed = learning.progress.paths[path.id]?.steps ?? {};
        const toApply = skipped.filter((id) => passed[id]?.status !== "passed");
        // The learner's code first, so nothing they wrote is lost; then the original's code.
        await snapshot(`before skipping ${toApply.join(", ") || stepId}`);
        const changes = [];
        for (const id of toApply) changes.push(await jobs.stepChanges(job, id));
        for (const [file, content] of filesForSkip(changes)) {
          if (content === null) await files.remove(file).catch(() => {});
          else await files.write(file, content);
        }
        // The end of the path: the learner's own code held back while it ran comes back (#120).
        if (!target) await restoreKept(files, path.id);
        await saveProgress((progress) => {
          const marked = withSkipped(progress, path.id, toApply);
          return target ? withCurrentStep(marked, path.id, target, new Date()) : withPathComplete(marked, path.id, new Date());
        });
        setMoving({ busy: false, error: null });
      } catch (error) {
        setMoving({ busy: false, error: error instanceof Error ? error.message : String(error) });
      }
    },
    [learning, stepId, jobs, job, moving.busy, snapshot, files, saveProgress],
  );

  // Time on the current step, counted while the window is in front (design/03 timeSpentSec).
  useEffect(() => {
    if (!learning || !stepId) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible" && document.hasFocus()) void saveProgress((progress) => withTimeSpent(progress, learning.path.id, stepId, TIME_TICK_MS / 1000));
    }, TIME_TICK_MS);
    return () => clearInterval(timer);
  }, [learning?.path.id, stepId, saveProgress]);

  const startLearning = useCallback(
    async (started: Job) => {
      if (!jobs) throw new Error("the analysis needs the KnYC desktop app");
      const root = started.input.workspace;
      if (!root) throw new Error("this analysis has no workspace folder");
      const start = await jobs.learningStart(started);
      await createFolder(root);
      // Another track in this workspace (#101): the learner's code is kept in a snapshot first.
      await startWorkspace(files, start, async () => void (await snapshot(`before starting ${start.path.id}`)));
      await syncPreparedSteps(
        files,
        start.path,
        (id) => jobs.stepChecks(started, id),
        () => jobs.testFiles(started),
      );
      reload();
    },
    [jobs, createFolder, files, reload, snapshot],
  );

  const value: LearningContext = {
    learning,
    job: job ?? undefined,
    stepId,
    checks,
    results,
    running,
    lesson,
    runChecks,
    stepProgress,
    hint,
    retryLesson: () => setLessonAttempt((n) => n + 1),
    takeHint,
    help,
    explain,
    ask,
    nextStep,
    skipTo,
    moving,
    reveal,
    startLearning,
  };
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** The learning context when there is one: screens that work without a workspace (the overview). */
export function useOptionalLearning(): LearningContext | null {
  return useContext(Context);
}

export function useLearning(): LearningContext {
  const context = useContext(Context);
  if (!context) throw new Error("useLearning must be used inside <LearningProvider>");
  return context;
}
