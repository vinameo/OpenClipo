# 04. Giao tiếp giữa các thành phần

App có 4 đường giao tiếp:

```
            ① invoke (IPC)                 ② HTTP
 Giao diện ◄──────────────► Lõi Rust       Giao diện ──────► Nhà cung cấp AI
                              │  ③ tiến trình con
                              ├──────────► ffmpeg / ffprobe
                              │  ④ ACP qua stdio (dự kiến)
                              └──────────► agy
```

## ① Giao diện ↔ Lõi Rust (Tauri IPC)

Giao diện gọi `invoke("tên_lệnh", tham_số)` và nhận về Promise. Lỗi từ Rust về dạng chuỗi dễ đọc. Mọi lệnh được bọc trong `src/lib/tauri.ts`.

| Lệnh | Tham số | Trả về | Việc |
|---|---|---|---|
| `create_project` | parent, name, initial | `{root, file}` | Tạo thư mục dự án và `project.json` |
| `load_project` | root | JSON dự án | Đọc `project.json` |
| `save_project` | root, data | — | Ghi file tạm rồi đổi tên |
| `write_asset` | root, rel, bytes | đường dẫn | Lưu ảnh/video/âm thanh vào dự án, chặn ghi ra ngoài thư mục |
| `set_secret` / `get_secret` / `delete_secret` | provider, value | — / key | API key trong kho bí mật hệ điều hành |
| `ffmpeg_info` | — | `{path, version}` | Tìm ffmpeg (cả trong `/opt/homebrew/bin`) |
| `probe_media` | path | JSON ffprobe | Đọc thời lượng, codec |
| `make_preview` | input, output | output | Chuyển clip về H.264/AAC MP4 |
| `image_to_clip` | image, seconds, output | output | Ảnh tĩnh thành clip |
| `concat_clips` | inputs[], output | output | Ghép clip theo thứ tự |

Khi chạy giao diện trong trình duyệt (`pnpm dev`, không có Rust), key tạm lưu trong localStorage và các lệnh file không dùng được.

## ② Giao diện ↔ Nhà cung cấp AI (HTTP)

Trong app, HTTP đi qua `tauri-plugin-http` (client của Rust) nên không vướng CORS. App chỉ gọi được các địa chỉ có trong `src-tauri/capabilities/default.json`: api.openai.com, generativelanguage.googleapis.com, api.anthropic.com, api.bfl.ai, Kling, và `localhost` / `127.0.0.1`.

### Lớp provider chung

Mọi nhà cung cấp đều theo một mẫu (`src/providers/types.ts`):

```ts
interface AiProvider {
  info: ProviderInfo;                       // tên, loại (cloud / kit trên máy), model gợi ý, có cần key
  health(ctx): Promise<HealthResult>;       // kiểm tra kết nối
  listModels?(ctx): Promise<string[]>;
  text?(req, ctx):   Promise<{ text }>;     // ý tưởng, kịch bản, tách cảnh
  image?(req, ctx):  Promise<MediaResult>;  // khung hình
  video?(req, ctx):  Promise<MediaResult>;  // clip
  speech?(req, ctx): Promise<MediaResult>;  // giọng đọc
}
```

`ctx` gồm địa chỉ API, key, tín hiệu huỷ và hàm báo tiến độ. Tác vụ lâu như video hay giọng đọc thì tự hỏi trạng thái định kỳ (`pollUntil`, mặc định 4 giây một lần, tối đa 15 phút).

Giao diện không gọi provider trực tiếp mà qua `services/generate.ts`:

```
Nút "Tạo ảnh" ─► generateImage() ─► lấy provider dự án đã chọn cho "image"
                                  ─► lấy key từ Keychain
                                  ─► tạo Job (hiện ở thanh tác vụ)
                                  ─► provider.image()
                                  ─► cập nhật cảnh, Job = xong / lỗi
```

### Các kit trên máy

| Kit | Cổng | Endpoint app dùng |
|---|---|---|
| gemini-kit | 8888 | `GET /health`, `POST /v1/chat/completions` (văn bản, kiểu OpenAI), `POST /api/image/generate` |
| flowkit | 8100 | `GET /api/flow/status`, `POST /api/flow/generate-image`, `POST /api/flow/generate-video-omni-text`, `POST /api/flow/check-status` |
| voice-colab-kit | 8890 | `GET /health`, `GET /api/voices`, `POST /api/tts`, `GET /api/tts/{job_id}`, `GET /api/tts/{job_id}/audio` |

flowkit trả dữ liệu gốc của Google, nên app tìm link ảnh và video bằng cách duyệt toàn bộ JSON (`findMediaUrls`).

### Thêm một nhà cung cấp mới

1. Viết file mới trong `src/providers/`, ví dụ `kling.ts`, theo mẫu `AiProvider`.
2. Thêm vào danh sách `PROVIDERS` trong `registry.ts`.
3. Thêm địa chỉ API vào `capabilities/default.json`.

## ③ Lõi Rust ↔ Python Sidecar (`ai-media-kit`)

Khi khởi động, `sidecar.rs` trong Tauri tự bật tiến trình con `ai-media-kit` (ưu tiên binary đóng gói bởi PyInstaller cạnh file thực thi của app, ở chế độ dev dùng `ai-media-kit/.venv/bin/python -m ai_media_kit.main`) kèm cờ `--parent-pid` để sidecar tự tắt nếu tiến trình mẹ dừng đột ngột.

| Dịch vụ trong `ai-media-kit` | HTTP | WebSocket (Extension) | Vai trò |
|---|---|---|---|
| Gemini Bridge | `127.0.0.1:8775` | `127.0.0.1:9775` | Chat OpenAI-compatible & tạo ảnh qua tab Gemini trên Chrome |
| Flow Bridge | `127.0.0.1:8776` | `127.0.0.1:9776` | Tạo ảnh, xuất 2K & tạo video qua tab Google Flow trên Chrome |
| Voice Colab | `127.0.0.1:8777` | — | Giọng đọc clone OmniVoice trên Google Colab T4 |

## ④ Lõi Rust ↔ ffmpeg

Rust chạy `ffmpeg` / `ffprobe` như tiến trình con (tokio), không khoá giao diện. Nếu lỗi, Rust trả về 8 dòng cuối của log ffmpeg để dễ đọc.

## ⑤ Khung chat agent qua `agy` (đề xuất, chưa làm)

Mục tiêu: xem xong muốn sửa gì thì gõ ngay trong app, ví dụ "đổi cảnh 3 thành ban ngày, viết lại prompt ảnh".

Máy đang có `agy` 1.5.23. Lệnh `agy acp` mở **Agent Client Protocol (ACP)**: JSON-RPC 2.0, mỗi dòng một thông điệp, qua stdin/stdout.

```
Giao diện                 Lõi Rust (agent.rs)                    agy acp
   │  agent_start(root)  ───►  chạy `agy acp`, cwd = thư mục dự án
   │                          ── initialize ─────────────────────►
   │                          ── session/new {cwd} ──────────────►
   │  agent_prompt(text) ───►  ── session/prompt ────────────────►
   │  ◄── sự kiện "agent://update" ◄── session/update (từng đoạn trả lời, lệnh đang chạy)
   │  ◄── hộp "Cho phép / Từ chối" ◄── session/request_permission
   │  agent_permit(id, ok) ──► ── trả lời quyền ─────────────────►
   │                          ◄── kết thúc lượt
   │  project.json đổi trên đĩa ─► Rust báo "project://changed" ─► giao diện tải lại
```

Cần chốt (xem tài liệu 08): agy chỉ được sửa nội dung phim hay cả mã nguồn app; chế độ duyệt quyền mặc định.
