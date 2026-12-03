use std::path::PathBuf;

fn file_type(body: &str, content_type: &str) -> (&'static str, &'static str) {
    let mime = content_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    if mime == "application/json" || mime.ends_with("+json") || serde_json::from_str::<serde_json::Value>(body).is_ok() {
        ("JSON", "json")
    } else if mime == "text/html" {
        ("HTML", "html")
    } else if mime == "application/xml" || mime == "text/xml" || mime.ends_with("+xml") {
        ("XML", "xml")
    } else {
        ("Text", "txt")
    }
}

fn save_selected(path: Option<PathBuf>, body: &str) -> Result<Option<String>, String> {
    let Some(path) = path else { return Ok(None) };
    crate::workspace_store::atomic_write(&path, body.as_bytes())?;
    Ok(Some(path.display().to_string()))
}

#[tauri::command]
pub async fn export_response(body: String, content_type: Option<String>) -> Result<Option<String>, String> {
    let (label, extension) = file_type(&body, content_type.as_deref().unwrap_or(""));
    let mut dialog = rfd::AsyncFileDialog::new()
        .set_title("Save response / 保存响应")
        .set_file_name(format!("response.{extension}"))
        .add_filter(label, &[extension])
        .add_filter("All files", &["*"]);
    if let Some(directory) = dirs::download_dir() {
        dialog = dialog.set_directory(directory);
    }
    let path = dialog.save_file().await.map(|file| file.path().to_path_buf());
    crate::background(move || save_selected(path, &body)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn response_types_choose_suitable_extensions() {
        assert_eq!(file_type("{}", ""), ("JSON", "json"));
        assert_eq!(file_type("", "application/problem+json; charset=UTF-8"), ("JSON", "json"));
        assert_eq!(file_type("<p>hello</p>", "text/html"), ("HTML", "html"));
        assert_eq!(file_type("<root />", "application/xml"), ("XML", "xml"));
        assert_eq!(file_type("hello", "text/plain"), ("Text", "txt"));
    }

    #[test]
    fn canceled_save_does_not_create_a_file() {
        assert_eq!(save_selected(None, "response content").unwrap(), None);
    }

    #[test]
    fn selected_path_keeps_raw_response_bytes_and_reports_errors() {
        let directory = std::env::temp_dir().join(format!("localpostman-export-{}", crate::uuid_token()));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("自选响应.json");
        let body = "{\"text\":\"响应\",\"number\":9007199254740993}\n";
        assert_eq!(save_selected(Some(path.clone()), body).unwrap(), Some(path.display().to_string()));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), body);
        assert!(save_selected(Some(directory.join("missing/response.json")), body).is_err());
        std::fs::remove_dir_all(directory).unwrap();
    }
}
