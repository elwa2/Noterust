//! PDF → images tool.
//!
//! Page rasterizing uses the PDF engine that ships with Windows
//! (`Windows.Data.Pdf`) through a small PowerShell script, so no new
//! dependency is needed. Encoding (JPEG/WebP/PNG), the quality search and the
//! output folders/ZIP files are handled by the app itself.
//!
//! Pages travel one at a time: the UI reads a rendered PNG, encodes it and
//! stores the result in a temporary job folder, so no command receives all
//! pages of a big PDF in one payload.

use std::collections::HashSet;
#[cfg(windows)]
use std::io::{BufRead, BufReader, Read};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

/// The renderer script, embedded so the exe stays a single file.
const RENDER_SCRIPT: &str = include_str!("../scripts/pdf_render.ps1");

/// Progress payload sent while one PDF is being rendered to pages.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PdfProgress {
    name: String,
    page: u32,
    pages: u32,
}

/// One PDF's stored pages for the combined ZIP archive.
#[derive(Debug, Deserialize)]
pub struct PdfZipItem {
    /// Folder name inside the archive (the PDF file stem).
    pub stem: String,
    /// Temporary job folder that holds the encoded pages.
    pub dir: String,
}

static JOB: AtomicU64 = AtomicU64::new(0);

fn temp_root() -> PathBuf {
    std::env::temp_dir().join("noterust-pdf")
}

fn clean_stem(stem: &str, fallback: &str) -> String {
    let cleaned: String = stem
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

fn unique_path(dir: &Path, stem: &str, suffix: &str) -> PathBuf {
    let mut candidate = dir.join(format!("{stem}{suffix}"));
    let mut counter = 2;
    while candidate.exists() {
        candidate = dir.join(format!("{stem} ({counter}){suffix}"));
        counter += 1;
    }
    candidate
}

fn part_path(target: &Path) -> PathBuf {
    let mut name = target.as_os_str().to_os_string();
    name.push(".part");
    PathBuf::from(name)
}

/// True when `dir` is a render/job folder created directly under our temp root.
fn under_temp_root(dir: &Path) -> bool {
    let Ok(target) = std::fs::canonicalize(dir) else {
        return false;
    };
    let Ok(root) = std::fs::canonicalize(temp_root()) else {
        return false;
    };
    target.parent() == Some(root.as_path())
}

/// Reads the encoded pages of one job folder, sorted by page name.
fn load_store(store_dir: &str) -> Result<Vec<(String, Vec<u8>)>, String> {
    let dir = PathBuf::from(store_dir);
    let read = std::fs::read_dir(&dir).map_err(|err| format!("تعذر قراءة الصفحات: {err}"))?;
    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
    for entry in read {
        let entry = entry.map_err(|err| err.to_string())?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = clean_stem(&entry.file_name().to_string_lossy(), "page");
        let bytes = std::fs::read(&path).map_err(|err| format!("تعذر قراءة الصفحة: {err}"))?;
        entries.push((name, bytes));
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    if entries.is_empty() {
        return Err("لا توجد صفحات للحفظ".to_string());
    }
    Ok(entries)
}

fn prepare_out_dir(out_dir: &str) -> Result<PathBuf, String> {
    let dir = PathBuf::from(out_dir);
    if !dir.is_dir() {
        std::fs::create_dir_all(&dir).map_err(|err| format!("تعذر تجهيز مكان الحفظ: {err}"))?;
    }
    Ok(dir)
}

/// One folder per PDF, named after the PDF (`name`, `name (2)`…).
fn save_folder(out_dir: &Path, stem: &str, pages: &[(String, Vec<u8>)]) -> Result<String, String> {
    let target = unique_path(out_dir, stem, "");
    std::fs::create_dir(&target).map_err(|err| format!("تعذر إنشاء المجلد: {err}"))?;
    for (name, data) in pages {
        if let Err(err) = std::fs::write(target.join(name), data) {
            let _ = std::fs::remove_dir_all(&target);
            return Err(format!("تعذر كتابة الصورة: {err}"));
        }
    }
    Ok(target.to_string_lossy().to_string())
}

/// One ZIP per PDF (`name.zip`, `name (2).zip`…), written to `.part` first.
fn save_zip(out_dir: &Path, stem: &str, pages: &[(String, Vec<u8>)]) -> Result<String, String> {
    let target = unique_path(out_dir, stem, ".zip");
    let part = part_path(&target);
    if let Err(err) = noterust_db::export::write_zip_entries(&part, pages) {
        let _ = std::fs::remove_file(&part);
        return Err(err.to_string());
    }
    if let Err(err) = std::fs::rename(&part, &target) {
        let _ = std::fs::remove_file(&part);
        return Err(format!("تعذر حفظ الأرشيف: {err}"));
    }
    Ok(target.to_string_lossy().to_string())
}

/// Images straight into the chosen folder as `name_001.jpg`, `name (2)_001.jpg`…
fn save_flat(out_dir: &Path, stem: &str, pages: &[(String, Vec<u8>)]) -> Result<String, String> {
    let mut prefix = stem.to_string();
    let mut counter = 2;
    while pages
        .iter()
        .any(|(name, _)| out_dir.join(format!("{prefix}_{name}")).exists())
    {
        prefix = format!("{stem} ({counter})");
        counter += 1;
    }
    let mut made: Vec<PathBuf> = Vec::with_capacity(pages.len());
    for (name, data) in pages {
        let path = out_dir.join(format!("{prefix}_{name}"));
        if let Err(err) = std::fs::write(&path, data) {
            for old in &made {
                let _ = std::fs::remove_file(old);
            }
            return Err(format!("تعذر كتابة الصورة: {err}"));
        }
        made.push(path);
    }
    Ok(out_dir.to_string_lossy().to_string())
}

/// Every PDF in one ZIP (`pdf-images.zip`) with a folder per PDF inside.
fn save_zip_all(out_dir: &Path, items: &[PdfZipItem]) -> Result<String, String> {
    let mut used: HashSet<String> = HashSet::new();
    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
    for item in items {
        let stem = clean_stem(&item.stem, "pdf");
        let mut folder = stem.clone();
        let mut counter = 2;
        while !used.insert(folder.to_lowercase()) {
            folder = format!("{stem} ({counter})");
            counter += 1;
        }
        for (name, data) in load_store(&item.dir)? {
            entries.push((format!("{folder}/{name}"), data));
        }
    }
    if entries.is_empty() {
        return Err("لا توجد صفحات للحفظ".to_string());
    }
    let target = unique_path(out_dir, "pdf-images", ".zip");
    let part = part_path(&target);
    if let Err(err) = noterust_db::export::write_zip_entries(&part, &entries) {
        let _ = std::fs::remove_file(&part);
        return Err(err.to_string());
    }
    if let Err(err) = std::fs::rename(&part, &target) {
        let _ = std::fs::remove_file(&part);
        return Err(format!("تعذر حفظ الأرشيف: {err}"));
    }
    Ok(target.to_string_lossy().to_string())
}

fn map_render_error(stderr: &str) -> String {
    let detail = stderr.trim().trim_start_matches("ERROR:").trim();
    if detail.eq_ignore_ascii_case("password") {
        "الملف محمي بكلمة مرور".to_string()
    } else {
        "تعذر قراءة ملف PDF — تأكد أنه ملف PDF صالح".to_string()
    }
}

#[cfg(windows)]
fn render_pdf_blocking(app: &AppHandle, path: &str, dpi: u32) -> Result<Vec<String>, String> {
    use std::os::windows::process::CommandExt;
    // CREATE_NO_WINDOW: keeps PowerShell from opening a black console window.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let root = temp_root();
    std::fs::create_dir_all(&root).map_err(|err| format!("تعذر تجهيز مجلد مؤقت: {err}"))?;
    let script = root.join("pdf_render.ps1");
    std::fs::write(&script, RENDER_SCRIPT)
        .map_err(|err| format!("تعذر كتابة سكربت العرض: {err}"))?;

    let source = PathBuf::from(path);
    if !source.is_file() {
        return Err("الملف غير موجود".to_string());
    }
    let name = source
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default();

    let render_dir = root.join(format!(
        "render-{}-{}",
        std::process::id(),
        JOB.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = std::fs::remove_dir_all(&render_dir);
    std::fs::create_dir_all(&render_dir)
        .map_err(|err| format!("تعذر إنشاء مجلد مؤقت: {err}"))?;

    let child = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(&script)
        .arg("-PdfPath")
        .arg(&source)
        .arg("-OutDir")
        .arg(&render_dir)
        .arg("-Dpi")
        .arg(dpi.to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    let mut child = match child {
        Ok(child) => child,
        Err(err) => {
            let _ = std::fs::remove_dir_all(&render_dir);
            return Err(format!("تعذر تشغيل محرك PDF: {err}"));
        }
    };

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    // stderr is drained on its own thread so the pipe can never block the child.
    let err_thread = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut pipe) = stderr {
            let mut buf = [0u8; 1024];
            loop {
                match pipe.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(count) => text.push_str(&String::from_utf8_lossy(&buf[..count])),
                }
            }
        }
        text
    });

    let mut pages: u32 = 0;
    let mut seen: u32 = 0;
    if let Some(out) = stdout {
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            let line = line.trim();
            if let Some(rest) = line.strip_prefix("COUNT ") {
                pages = rest.trim().parse().unwrap_or(0);
            } else if line.starts_with("PAGE ") {
                seen += 1;
                if pages > 0 {
                    let _ = app.emit(
                        "pdf-progress",
                        PdfProgress {
                            name: name.clone(),
                            page: seen,
                            pages,
                        },
                    );
                }
            }
        }
    }
    let status = child.wait();
    let stderr_text = err_thread.join().unwrap_or_default();
    let status = match status {
        Ok(status) => status,
        Err(err) => {
            let _ = std::fs::remove_dir_all(&render_dir);
            return Err(format!("تعذر انتظار محرك PDF: {err}"));
        }
    };
    if !status.success() {
        let _ = std::fs::remove_dir_all(&render_dir);
        tracing::warn!(error = %stderr_text.trim(), "pdf render failed");
        return Err(map_render_error(&stderr_text));
    }
    if pages == 0 {
        let _ = std::fs::remove_dir_all(&render_dir);
        return Err("الملف لا يحتوي على صفحات".to_string());
    }
    let mut files = Vec::with_capacity(pages as usize);
    for index in 1..=pages {
        let file = render_dir.join(format!("page-{index:06}.png"));
        if !file.is_file() {
            let _ = std::fs::remove_dir_all(&render_dir);
            return Err("تعذر عرض صفحة من الملف".to_string());
        }
        files.push(file.to_string_lossy().to_string());
    }
    Ok(files)
}

#[cfg(not(windows))]
fn render_pdf_blocking(_app: &AppHandle, _path: &str, _dpi: u32) -> Result<Vec<String>, String> {
    Err("تحويل PDF متاح على ويندوز فقط حاليًا".to_string())
}

/// Lets the user pick one or more PDF files.
#[tauri::command]
pub async fn pick_pdf_files() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let paths = rfd::FileDialog::new()
            .set_title("اختر ملفات PDF")
            .add_filter("ملفات PDF", &["pdf"])
            .pick_files()
            .unwrap_or_default();
        paths
            .into_iter()
            .map(|path| path.to_string_lossy().to_string())
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|err| err.to_string())
}

/// Lets the user pick the folder that receives the images/ZIP files.
#[tauri::command]
pub async fn pick_output_folder() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        rfd::FileDialog::new()
            .set_title("اختر مكان الحفظ")
            .pick_folder()
            .map(|path| path.to_string_lossy().to_string())
    })
    .await
    .map_err(|err| err.to_string())
}

/// Renders every page of one PDF to temporary PNG files and returns their paths.
#[tauri::command]
pub async fn pdf_render_pdf(
    app: AppHandle,
    path: String,
    dpi: u32,
) -> Result<Vec<String>, String> {
    if !(30..=600).contains(&dpi) {
        return Err("الدقة من 30 إلى 600".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || render_pdf_blocking(&app, &path, dpi))
        .await
        .map_err(|err| format!("تعذر تنفيذ التحويل: {err}"))?
}

/// Returns one rendered page as raw PNG bytes.
#[tauri::command]
pub fn pdf_read_page(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = std::fs::read(&path).map_err(|err| format!("تعذر قراءة الصفحة: {err}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Creates an empty temporary job folder that receives the encoded pages.
#[tauri::command]
pub fn pdf_new_store() -> Result<String, String> {
    let root = temp_root();
    std::fs::create_dir_all(&root).map_err(|err| format!("تعذر تجهيز مجلد مؤقت: {err}"))?;
    let dir = root.join(format!(
        "job-{}-{}",
        std::process::id(),
        JOB.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|err| format!("تعذر إنشاء مجلد مؤقت: {err}"))?;
    Ok(dir.to_string_lossy().to_string())
}

/// Stores one encoded page (base64) inside a job folder.
#[tauri::command]
pub fn pdf_store_page(dir: String, name: String, data: String) -> Result<(), String> {
    let target = PathBuf::from(&dir);
    if !under_temp_root(&target) {
        return Err("مجلد مؤقت غير صالح".to_string());
    }
    let bytes = noterust_crypto::decode_base64(&data)
        .map_err(|_| "بيانات صورة غير صالحة".to_string())?;
    let file = target.join(clean_stem(&name, "page"));
    std::fs::write(&file, bytes).map_err(|err| format!("تعذر تخزين الصفحة: {err}"))?;
    Ok(())
}

/// Lets the user pick one or more images (for the images → PDF mode).
#[tauri::command]
pub async fn pick_image_files() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let paths = rfd::FileDialog::new()
            .set_title("اختر صورًا")
            .add_filter("صور", &["png", "jpg", "jpeg", "webp", "bmp", "gif"])
            .pick_files()
            .unwrap_or_default();
        paths
            .into_iter()
            .map(|path| path.to_string_lossy().to_string())
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|err| err.to_string())
}

/// Writes one base64 chunk into a job-folder file (append or start). The UI
/// streams a generated PDF this way so no single command carries the whole file.
#[tauri::command]
pub fn pdf_write_chunk(dir: String, name: String, data: String, append: bool) -> Result<(), String> {
    let target = PathBuf::from(&dir);
    if !under_temp_root(&target) {
        return Err("مجلد مؤقت غير صالح".to_string());
    }
    let bytes =
        noterust_crypto::decode_base64(&data).map_err(|_| "بيانات ملف غير صالحة".to_string())?;
    let file = target.join(clean_stem(&name, "file"));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true);
    if append {
        options.append(true);
    } else {
        options.truncate(true);
    }
    let mut handle = options
        .open(&file)
        .map_err(|err| format!("تعذر كتابة الملف: {err}"))?;
    handle
        .write_all(&bytes)
        .map_err(|err| format!("تعذر كتابة الملف: {err}"))?;
    Ok(())
}

fn save_generated_file(
    out_dir: &str,
    stem: &str,
    store_dir: &str,
    file_name: &str,
) -> Result<String, String> {
    let source = PathBuf::from(store_dir).join(clean_stem(file_name, "file.pdf"));
    let bytes = std::fs::read(&source).map_err(|err| format!("تعذر قراءة الملف: {err}"))?;
    if bytes.is_empty() {
        return Err("الملف فارغ".to_string());
    }
    let dir = prepare_out_dir(out_dir)?;
    let stem = clean_stem(stem, "file");
    let ext = source
        .extension()
        .map(|value| format!(".{}", value.to_string_lossy()))
        .unwrap_or_default();
    let target = unique_path(&dir, &stem, &ext);
    let part = part_path(&target);
    if let Err(err) = std::fs::write(&part, &bytes) {
        let _ = std::fs::remove_file(&part);
        return Err(format!("تعذر حفظ الملف: {err}"));
    }
    if let Err(err) = std::fs::rename(&part, &target) {
        let _ = std::fs::remove_file(&part);
        return Err(format!("تعذر حفظ الملف: {err}"));
    }
    Ok(target.to_string_lossy().to_string())
}

/// Copies a file from a job folder into the output folder as `stem.ext`,
/// never overwriting an existing file.
#[tauri::command]
pub async fn pdf_save_file(
    out_dir: String,
    stem: String,
    store_dir: String,
    file_name: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_generated_file(&out_dir, &stem, &store_dir, &file_name)
    })
    .await
    .map_err(|err| err.to_string())?
}

/// Saves one PDF's stored pages as a folder, a ZIP file or flat images.
#[tauri::command]
pub async fn pdf_save(
    out_dir: String,
    mode: String,
    stem: String,
    store_dir: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let pages = load_store(&store_dir)?;
        let dir = prepare_out_dir(&out_dir)?;
        let stem = clean_stem(&stem, "pdf");
        match mode.as_str() {
            "folder" => save_folder(&dir, &stem, &pages),
            "zip" => save_zip(&dir, &stem, &pages),
            "flat" => save_flat(&dir, &stem, &pages),
            _ => Err("نمط الحفظ غير معروف".to_string()),
        }
    })
    .await
    .map_err(|err| err.to_string())?
}

/// Saves every PDF into one ZIP archive (`pdf-images.zip`).
#[tauri::command]
pub async fn pdf_save_zip_all(out_dir: String, items: Vec<PdfZipItem>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = prepare_out_dir(&out_dir)?;
        save_zip_all(&dir, &items)
    })
    .await
    .map_err(|err| err.to_string())?
}

/// Opens a folder (or file) in the system file manager.
#[tauri::command]
pub async fn pdf_open_folder(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = PathBuf::from(path);
        #[cfg(windows)]
        {
            Command::new("explorer")
                .arg(&target)
                .spawn()
                .map(|_| ())
                .map_err(|err| err.to_string())
        }
        #[cfg(not(windows))]
        {
            Command::new("xdg-open")
                .arg(&target)
                .spawn()
                .map(|_| ())
                .map_err(|err| err.to_string())
        }
    })
    .await
    .map_err(|err| err.to_string())?
}

/// Deletes the temporary render and job folders of a finished conversion.
#[tauri::command]
pub fn pdf_cleanup(paths: Vec<String>) -> Result<(), String> {
    for raw in paths {
        let target = PathBuf::from(&raw);
        if !target.exists() {
            continue;
        }
        let Ok(canonical) = std::fs::canonicalize(&target) else {
            continue;
        };
        let name = canonical
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_default();
        let ours = name.starts_with("render-") || name.starts_with("job-");
        if ours && under_temp_root(&canonical) {
            let _ = std::fs::remove_dir_all(&canonical);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_do_not_escape_the_folder() {
        assert_eq!(clean_stem("../a\\b:c", "pdf"), "-a-b-c");
        assert_eq!(clean_stem("   ", "pdf"), "pdf");
    }

    #[test]
    fn unique_path_adds_counter() {
        let dir = temp_dir("unique");
        let first = unique_path(&dir, "book", ".zip");
        assert_eq!(first.file_name().unwrap(), "book.zip");
        std::fs::write(&first, b"x").expect("write");
        let second = unique_path(&dir, "book", ".zip");
        assert_eq!(second.file_name().unwrap(), "book (2).zip");
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("noterust-pdf-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("dir");
        dir
    }

    /// Creates a job folder holding the given pages, like the UI does.
    fn store(pages: &[(&str, &[u8])]) -> String {
        let dir = pdf_new_store().expect("store");
        for (name, data) in pages {
            pdf_store_page(
                dir.clone(),
                (*name).to_string(),
                noterust_crypto::encode_base64(data),
            )
            .expect("store page");
        }
        dir
    }

    fn decode(dir: &str) -> Vec<(String, Vec<u8>)> {
        load_store(dir).expect("load store")
    }

    #[test]
    fn folder_zip_and_flat_outputs_get_unique_names() {
        let dir = temp_dir("out");
        let pages = decode(&store(&[("001.jpg", b"a"), ("002.jpg", b"b")]));
        assert_eq!(pages.len(), 2);
        assert_eq!(pages[0].0, "001.jpg");
        assert_eq!(pages[1].1, b"b");

        let first = save_folder(&dir, "book", &pages).expect("folder");
        let second = save_folder(&dir, "book", &pages).expect("folder 2");
        assert_eq!(
            std::fs::read(Path::new(&first).join("002.jpg")).expect("read"),
            b"b"
        );
        assert!(first.ends_with("book"), "{first}");
        assert!(second.ends_with("book (2)"), "{second}");

        let zip_first = save_zip(&dir, "book", &pages).expect("zip");
        let zip_second = save_zip(&dir, "book", &pages).expect("zip 2");
        assert!(zip_first.ends_with("book.zip"), "{zip_first}");
        assert!(zip_second.ends_with("book (2).zip"), "{zip_second}");
        assert!(Path::new(&zip_first).is_file());
        assert!(!Path::new(&format!("{zip_first}.part")).exists());

        save_flat(&dir, "book", &pages).expect("flat");
        assert!(dir.join("book_001.jpg").is_file());
        assert!(dir.join("book_002.jpg").is_file());
        save_flat(&dir, "book", &pages).expect("flat 2");
        assert!(dir.join("book (2)_001.jpg").is_file());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn combined_zip_keeps_pdfs_in_separate_folders() {
        let dir = temp_dir("all");
        let first = store(&[("001.png", b"a")]);
        let second = store(&[("001.png", b"b")]);
        let items = vec![
            PdfZipItem {
                stem: "same".to_string(),
                dir: first.clone(),
            },
            PdfZipItem {
                stem: "same".to_string(),
                dir: second.clone(),
            },
        ];
        let target = save_zip_all(&dir, &items).expect("zip all");
        assert!(target.ends_with("pdf-images.zip"), "{target}");
        let bytes = std::fs::read(&target).expect("read zip");
        assert_eq!(&bytes[..2], b"PK");
        // Both entries are stored inside the archive, one folder per PDF.
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("same/001.png"), "missing first folder");
        assert!(text.contains("same (2)/001.png"), "missing second folder");
        let again = save_zip_all(&dir, &items).expect("zip all 2");
        assert!(again.ends_with("pdf-images (2).zip"), "{again}");

        pdf_cleanup(vec![first.clone(), second.clone()]).expect("cleanup");
        assert!(!Path::new(&first).exists());
        assert!(!Path::new(&second).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn job_folders_outside_the_temp_root_are_rejected() {
        let dir = temp_dir("guard");
        assert!(pdf_store_page(
            dir.to_string_lossy().to_string(),
            "001.jpg".to_string(),
            noterust_crypto::encode_base64(b"x"),
        )
        .is_err());
        // Cleanup must not touch ordinary folders either.
        pdf_cleanup(vec![dir.to_string_lossy().to_string()]).expect("cleanup");
        assert!(dir.is_dir());
        let _ = std::fs::remove_dir_all(&dir);

        let empty = store(&[]);
        assert!(load_store(&empty).is_err());
        pdf_cleanup(vec![empty]).expect("cleanup empty");
    }

    #[test]
    fn chunks_build_one_file_that_saves_with_a_unique_name() {
        let dir = temp_dir("chunks");
        let store_dir = pdf_new_store().expect("store");
        let file_name = "images.pdf".to_string();
        pdf_write_chunk(
            store_dir.clone(),
            file_name.clone(),
            noterust_crypto::encode_base64(b"%PDF-1."),
            false,
        )
        .expect("chunk 1");
        pdf_write_chunk(
            store_dir.clone(),
            file_name.clone(),
            noterust_crypto::encode_base64(b"4 test"),
            true,
        )
        .expect("chunk 2");
        let stored = std::fs::read(Path::new(&store_dir).join("images.pdf")).expect("read store");
        assert_eq!(stored, b"%PDF-1.4 test");

        let out = dir.to_string_lossy().to_string();
        let first = save_generated_file(&out, "book", &store_dir, "images.pdf").expect("save 1");
        let second = save_generated_file(&out, "book", &store_dir, "images.pdf").expect("save 2");
        assert!(first.ends_with("book.pdf"), "{first}");
        assert!(second.ends_with("book (2).pdf"), "{second}");
        assert_eq!(std::fs::read(&first).expect("read saved"), b"%PDF-1.4 test");
        assert!(!Path::new(&format!("{first}.part")).exists());
        pdf_cleanup(vec![store_dir]).expect("cleanup");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn chunks_outside_the_temp_root_are_rejected() {
        let dir = temp_dir("chunks-guard");
        assert!(pdf_write_chunk(
            dir.to_string_lossy().to_string(),
            "images.pdf".to_string(),
            noterust_crypto::encode_base64(b"x"),
            false,
        )
        .is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
