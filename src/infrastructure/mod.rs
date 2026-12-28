//! Infrastructure adapters for durable and remote dependencies.

pub mod accounts;
pub mod gemini;
pub mod organizations;
pub mod postgres;
pub mod s3;
pub mod staging;

pub(crate) mod contacts;
pub(crate) mod render;
