//! EMF / WMF 矢量图光栅化。
//!
//! xlsx / docx 里的 EMF、WMF 是 Windows 图元文件，浏览器画不出来。这里直接调用系统自带的
//! GDI+ 把它们画进位图再存成 PNG，前端拿到的就是普通图片，不用再关心原始格式。

use std::ffi::c_void;
use std::path::PathBuf;
use std::sync::OnceLock;

const PIXEL_FORMAT_32BPP_ARGB: i32 = 0x0026_200A;
const INTERPOLATION_HIGH_QUALITY_BICUBIC: i32 = 7;
const SMOOTHING_ANTIALIAS: i32 = 4;
const MAX_SIDE: i32 = 2600;

#[repr(C)]
#[derive(Clone, Copy)]
struct Guid {
    d1: u32,
    d2: u16,
    d3: u16,
    d4: [u8; 8],
}

/// GDI+ 内置 PNG 编码器：{557CF406-1A04-11D3-9A73-0000F81EF32E}
const PNG_ENCODER: Guid = Guid {
    d1: 0x557C_F406,
    d2: 0x1A04,
    d3: 0x11D3,
    d4: [0x9A, 0x73, 0x00, 0x00, 0xF8, 0x1E, 0xF3, 0x2E],
};

#[repr(C)]
struct StartupInput {
    version: u32,
    debug_event_callback: *mut c_void,
    suppress_background_thread: i32,
    suppress_external_codecs: i32,
}

#[cfg(target_os = "windows")]
#[link(name = "gdiplus")]
extern "system" {
    fn GdiplusStartup(token: *mut usize, input: *const StartupInput, output: *mut c_void) -> i32;
    fn GdipLoadImageFromFile(filename: *const u16, image: *mut *mut c_void) -> i32;
    fn GdipGetImageWidth(image: *mut c_void, width: *mut u32) -> i32;
    fn GdipGetImageHeight(image: *mut c_void, height: *mut u32) -> i32;
    fn GdipCreateBitmapFromScan0(
        width: i32,
        height: i32,
        stride: i32,
        format: i32,
        scan0: *mut u8,
        bitmap: *mut *mut c_void,
    ) -> i32;
    fn GdipGetImageGraphicsContext(image: *mut c_void, graphics: *mut *mut c_void) -> i32;
    fn GdipGraphicsClear(graphics: *mut c_void, color: u32) -> i32;
    fn GdipSetInterpolationMode(graphics: *mut c_void, mode: i32) -> i32;
    fn GdipSetSmoothingMode(graphics: *mut c_void, mode: i32) -> i32;
    fn GdipDrawImageRectI(graphics: *mut c_void, image: *mut c_void, x: i32, y: i32, w: i32, h: i32) -> i32;
    fn GdipDeleteGraphics(graphics: *mut c_void) -> i32;
    fn GdipSaveImageToFile(image: *mut c_void, filename: *const u16, clsid: *const Guid, params: *const c_void) -> i32;
    fn GdipDisposeImage(image: *mut c_void) -> i32;
}

#[cfg(target_os = "windows")]
#[link(name = "shlwapi")]
extern "system" {}

fn ensure_gdiplus() -> Result<(), String> {
    #[cfg(not(target_os = "windows"))]
    {
        return Err("只有 Windows 能转换 EMF/WMF".into());
    }
    #[cfg(target_os = "windows")]
    {
        static TOKEN: OnceLock<Result<usize, String>> = OnceLock::new();
        let started = TOKEN.get_or_init(|| {
            let input = StartupInput {
                version: 1,
                debug_event_callback: std::ptr::null_mut(),
                suppress_background_thread: 0,
                suppress_external_codecs: 0,
            };
            let mut token: usize = 0;
            let status = unsafe { GdiplusStartup(&mut token, &input, std::ptr::null_mut()) };
            if status == 0 {
                Ok(token)
            } else {
                Err(format!("GDI+ 初始化失败（{status}）"))
            }
        });
        started.as_ref().map(|_| ()).map_err(|error| error.clone())
    }
}

fn to_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((triple >> 6) & 0x3F) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(triple & 0x3F) as usize] as char } else { '=' });
    }
    out
}

fn wide(path: &std::path::Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    let mut out: Vec<u16> = path.as_os_str().encode_wide().collect();
    out.push(0);
    out
}

/// 把 EMF/WMF 字节画成 PNG，返回不带前缀的 base64。
pub fn rasterize(bytes: &[u8], scale: f32) -> Result<String, String> {
    if bytes.is_empty() {
        return Err("图元文件是空的".into());
    }
    ensure_gdiplus()?;

    #[cfg(not(target_os = "windows"))]
    {
        let _ = scale;
        return Err("只有 Windows 能转换 EMF/WMF".into());
    }

    #[cfg(target_os = "windows")]
    unsafe {
        // 不用 COM 内存流（STA 线程没有消息泵会死锁），先落成临时文件再让 GDI+ 读。
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        let suffix = if bytes.len() > 4 && &bytes[0..4] == b"\x01\x00\x00\x00" { "wmf" } else { "emf" };
        let source: PathBuf = std::env::temp_dir().join(format!("metafile-{stamp}-{}.{suffix}", std::process::id()));
        std::fs::write(&source, bytes).map_err(|error| format!("无法写入临时图元文件：{error}"))?;
        let source_wide = wide(&source);

        let mut image: *mut c_void = std::ptr::null_mut();
        let status = GdipLoadImageFromFile(source_wide.as_ptr(), &mut image);
        let _ = std::fs::remove_file(&source);
        if status != 0 || image.is_null() {
            return Err(format!("无法读取图元文件（{status}）"));
        }

        let mut raw_w: u32 = 0;
        let mut raw_h: u32 = 0;
        GdipGetImageWidth(image, &mut raw_w);
        GdipGetImageHeight(image, &mut raw_h);
        let mut width = ((raw_w as f32) * scale.max(1.0)).round() as i32;
        let mut height = ((raw_h as f32) * scale.max(1.0)).round() as i32;
        if width <= 0 || height <= 0 {
            width = 480;
            height = 360;
        }
        if width > MAX_SIDE || height > MAX_SIDE {
            let shrink = MAX_SIDE as f32 / width.max(height) as f32;
            width = ((width as f32) * shrink).round().max(1.0) as i32;
            height = ((height as f32) * shrink).round().max(1.0) as i32;
        }

        let mut bitmap: *mut c_void = std::ptr::null_mut();
        let status = GdipCreateBitmapFromScan0(width, height, 0, PIXEL_FORMAT_32BPP_ARGB, std::ptr::null_mut(), &mut bitmap);
        if status != 0 || bitmap.is_null() {
            GdipDisposeImage(image);
            return Err(format!("无法创建位图（{status}）"));
        }

        let mut graphics: *mut c_void = std::ptr::null_mut();
        let status = GdipGetImageGraphicsContext(bitmap, &mut graphics);
        if status != 0 || graphics.is_null() {
            GdipDisposeImage(bitmap);
            GdipDisposeImage(image);
            return Err(format!("无法创建绘图上下文（{status}）"));
        }
        GdipGraphicsClear(graphics, 0xFFFF_FFFF);
        GdipSetInterpolationMode(graphics, INTERPOLATION_HIGH_QUALITY_BICUBIC);
        GdipSetSmoothingMode(graphics, SMOOTHING_ANTIALIAS);
        GdipDrawImageRectI(graphics, image, 0, 0, width, height);
        GdipDeleteGraphics(graphics);

        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        let temp: PathBuf = std::env::temp_dir().join(format!("metafile-{stamp}-{}.png", std::process::id()));
        let target = wide(&temp);
        let status = GdipSaveImageToFile(bitmap, target.as_ptr(), &PNG_ENCODER, std::ptr::null());
        GdipDisposeImage(bitmap);
        GdipDisposeImage(image);

        if status != 0 {
            return Err(format!("无法写出 PNG（{status}）"));
        }
        let data = std::fs::read(&temp).map_err(|error| format!("读取转换结果失败：{error}"))?;
        let _ = std::fs::remove_file(&temp);
        Ok(to_base64(&data))
    }
}