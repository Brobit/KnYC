//! Runs commands and checks for KnYC (design/02-analysis-pipeline.md ⑧, design/03 CheckRun).

pub mod check;
pub mod compose;
pub mod container;
pub mod docker;
pub mod gotest;
pub mod http;
pub mod postgres;
pub mod pty;
pub mod python;
pub mod report;
pub mod run;
pub mod stream;
pub mod trx;
pub mod ui;
