#![recursion_limit = "256"]
#![allow(clippy::too_many_arguments)]
#![allow(clippy::collapsible_if)]
#![allow(clippy::type_complexity)]

pub mod ai_extract;
pub mod auth;
pub mod backup;
pub mod capabilities;
pub mod config;
pub mod db;
pub mod error;
pub mod export;
pub mod migrations;
pub mod modules;
pub mod routes;
pub mod state;
pub mod storage;
pub mod worker;
