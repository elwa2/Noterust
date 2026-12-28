//! Image tools: pick images/folders, list images in a folder tree, read one
//! image and write an encoded result back to the chosen output folder.
//!
//! The UI does the decoding, resizing and encoding (canvas), then sends each
//! result as base64 so no single command receives all images of a batch.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::ipc::Response;

const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp", "gif"];

/// One image found inside a picked folder tree.
#[derive(Debug, Serialize)]
pub struct ImageEntry {
    /// Full path on disk.
    pub path: String,
    /// Path relative to the picked folder, using `/` between folders.
    pub relative: String,
}

fn has_image_extension(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|value| value.to_str()) else {
        return false;
    };
    let ext = ext.to_ascii_lowercase();
    IMAGE_EXTENSIONS.contains(&ext.as_str())
}

fn collect_images(root: &Path, dir: &Path, out: &mut Vec<ImageEntry>, depth: u32) {
    if depth > 24 {
        return;
    }
    let Ok(read) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in read.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            collect_images(root, &path, out, depth + 1);
        } else if kind.is_file() && has_image_extension(&path) {
            let Ok(relative) = path.strip_prefix(root) else {
                continue;
            };
            let relative = relative
                .components()
                .map(|part| part.as_os_str().to_string_lossy().to_string())
                .collect::<Vec<_>>()
                .join("/");
            out.push(ImageEntry {
                path: path.to_string_lossy().to_string(),
                relative,
            });
        }
    }
}

/// Lets the user pick one folder that holds images (subfolders included).
#[tauri::command]
pub async fn pick_image_folder() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        rfd::FileDialog::new()
            .set_title("اختر مجلد الصور")
            .pick_folder()
            .map(|path| path.to_string_lossy().to_string())
    })
    .await
    .map_err(|err| err.to_string())
}

/// Lists every image inside a folder, including its subfolders.
#[tauri::command]
pub async fn list_image_folder(dir: String) -> Result<Vec<ImageEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = PathBuf::from(&dir);
        if !root.is_dir() {
            return Err("المجلد غير موجود".to_string());
        }
        let mut entries: Vec<ImageEntry> = Vec::new();
        collect_images(&root, &root, &mut entries, 0);
        entries.sort_by(|a, b| a.relative.to_lowercase().cmp(&b.relative.to_lowercase()));
        Ok(entries)
    })
    .await
    .map_err(|err| err.to_string())?
}

/// Returns one image file as raw bytes.
#[tauri::command]
pub fn image_read_file(path: String) -> Result<Response, String> {
    let bytes = std::fs::read(&path).map_err(|err| format!("تعذر قراءة الصورة: {err}"))?;
    Ok(Response::new(bytes))
}

fn clean_component(value: &str, fallback: &str) -> String {
    let cleaned: String = value
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\n' | '\r' | '\t' => '-',
            other => other,
        })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').trim().to_string();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

/// Turns a `/` or `\` separated relative folder into safe path components.
fn clean_relative(rel: &str) -> PathBuf {
    let mut out = PathBuf::new();
    for part in rel.split(['/', '\\']) {
        let part = part.trim();
        if part.is_empty() || part == "." || part == ".." {
            continue;
        }
        out.push(clean_component(part, "folder"));
    }
    out
}

fn unique_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let mut candidate = dir.join(format!("{stem}{ext}"));
    let mut counter = 2;
    while candidate.exists() {
        candidate = dir.join(format!("{stem} ({counter}){ext}"));
        counter += 1;
    }
    candidate
}

fn save_image_data(
    out_dir: &str,
    rel_dir: &str,
    file_name: &str,
    data: &str,
) -> Result<String, String> {
    let bytes = noterust_crypto::decode_base64(data)
        .map_err(|_| "بيانات صورة غير صالحة".to_string())?;
    if bytes.is_empty() {
        return Err("الصورة فارغة".to_string());
    }
    let name = clean_component(file_name, "image");
    let path = Path::new(&name);
    let stem = clean_component(
        &path
            .file_stem()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_default(),
        "image",
    );
    let ext = path
        .extension()
        .map(|value| {
            let value: String = value
                .to_string_lossy()
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .collect();
            if value.is_empty() {
                String::new()
            } else {
                format!(".{}", value.to_ascii_lowercase())
            }
        })
        .unwrap_or_default();

    let root = PathBuf::from(out_dir);
    std::fs::create_dir_all(&root).map_err(|err| format!("تعذر تجهيز مكان الحفظ: {err}"))?;
    let dir = root.join(clean_relative(rel_dir));
    std::fs::create_dir_all(&dir).map_err(|err| format!("تعذر إنشاء المجلد: {err}"))?;
    let target = unique_path(&dir, &stem, &ext);
    let part = PathBuf::from(format!("{}.part", target.to_string_lossy()));
    if let Err(err) = std::fs::write(&part, &bytes) {
        let _ = std::fs::remove_file(&part);
        return Err(format!("تعذر حفظ الصورة: {err}"));
    }
    if let Err(err) = std::fs::rename(&part, &target) {
        let _ = std::fs::remove_file(&part);
        return Err(format!("تعذر حفظ الصورة: {err}"));
    }
    Ok(target.to_string_lossy().to_string())
}

/// Writes one encoded image (base64) to `out_dir/rel_dir/file_name`, never
/// overwriting an existing file (`name (2).ext` instead).
#[tauri::command]
pub async fn image_save_data(
    out_dir: String,
    rel_dir: String,
    file_name: String,
    data: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || save_image_data(&out_dir, &rel_dir, &file_name, &data))
        .await
        .map_err(|err| err.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_folders_cannot_escape_output() {
        assert_eq!(clean_relative("a/../../b\\c"), PathBuf::from("a").join("b").join("c"));
        assert_eq!(clean_relative(".."), PathBuf::new());
    }

    #[test]
    fn saves_into_subfolders_without_overwrite() {
        let dir = std::env::temp_dir().join(format!("noterust-images-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let data = noterust_crypto::encode_base64(b"abc");
        let out = dir.to_string_lossy().to_string();
        let first = save_image_data(&out, "sub/deep", "photo.webp", &data).expect("first");
        let second = save_image_data(&out, "sub/deep", "photo.webp", &data).expect("second");
        assert!(first.ends_with("sub\\deep\\photo.webp") || first.ends_with("sub/deep/photo.webp"));
        assert!(second.ends_with("photo (2).webp"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
