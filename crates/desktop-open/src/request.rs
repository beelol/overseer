//! The allowlisted desktop-open request, with no commands or caller-provided arguments.
use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    content = "value",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum Application {
    Name(String),
    BundleId(String),
    Path(String),
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum OpenMode {
    #[default]
    Document,
    UnityProject,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub application: Application,
    pub path: Option<String>,
    #[serde(default)]
    pub open_mode: OpenMode,
}

impl Request {
    pub fn validate(&self) -> Result<()> {
        let value = match &self.application {
            Application::Name(value) | Application::BundleId(value) | Application::Path(value) => {
                value
            }
        };
        if value.trim().is_empty() || value.len() > 4096 || value.chars().any(char::is_control) {
            bail!("Choose a nonempty application name, bundle ID or absolute .app path");
        }
        match &self.application {
            Application::Name(name) if name.starts_with('-') || name.contains('/') => {
                bail!("Application names cannot be options or paths");
            }
            Application::BundleId(id)
                if !id.contains('.')
                    || id.split('.').any(str::is_empty)
                    || !id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') =>
            {
                bail!("Invalid application bundle ID");
            }
            Application::Path(path)
                if !Path::new(path).is_absolute() || !path.ends_with(".app") =>
            {
                bail!("Choose an absolute .app path to select an installed version");
            }
            _ => {}
        }
        if let Some(path) = &self.path {
            if !Path::new(path).is_absolute()
                || path.len() > 4096
                || path.chars().any(char::is_control)
            {
                bail!("The document or project must be an absolute local path");
            }
        }
        if self.open_mode == OpenMode::UnityProject
            && (self.path.is_none() || !matches!(self.application, Application::Path(_)))
        {
            bail!("Unity project opening needs a project path and an exact editor .app path");
        }
        Ok(())
    }
}
