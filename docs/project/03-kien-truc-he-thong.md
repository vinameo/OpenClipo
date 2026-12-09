# 03. Kiến trúc hệ thống

## Bức tranh lớn

```
┌────────────────────────────── App OpenClipo (Tauri 2) ──────────────────────────────┐
│                                                                                      │
│  ┌──────────────── Giao diện (React + TypeScript, chạy trong WebView) ───────────┐  │
│  │  6 bước · storyboard · timeline · bảng thuộc tính · cài đặt · thanh tác vụ     │  │
│  │                                                                               │  │
│  │  store (Zustand) ──► services/generate.ts ──► providers/* (lớp provider chung)│  │
│  └──────────┬──────────────────────────────────────────────────┬────────────────┘  │
│             │ invoke(): gọi lệnh Rust                           │ HTTP              │
│  ┌──────────▼───────── Lõi Rust ─────────────┐                  │                   │
│  │ project.rs   thư mục dự án, project.json  │                  │                   │
│  │ media.rs     ffmpeg / ffprobe             │                  │                   │
│  │ secrets.rs   Keychain / Credential Manager│                  │                   │
│  │ (dự kiến) agent.rs  chạy `agy acp`        │                  │                   │
│  └───────┬──────────────────┬────────────────┘                  │                   │
└──────────┼──────────────────┼───────────────────────────────────┼───────────────────┘
           │                  │                                   │
     ổ đĩa (thư mục dự án)  ffmpeg              ┌─────────────────┴──────────────────┐
                                                │ Kit trên máy        Cloud API       │
                                                │ gemini-kit :8888    OpenAI          │
                                                │ flowkit    :8100    Gemini API      │
                                                │ voice-kit  :8890    Anthropic Claude│
                                                └─────────────────────────────────────┘
```

**Nguyên tắc chia việc:**
- **Giao diện (React)** lo hiển thị, giữ trạng thái dự án, và gọi API AI.
- **Lõi Rust** lo những việc WebView không nên tự làm: đọc ghi file, chạy ffmpeg, cất bí mật vào hệ điều hành, và sau này chạy agent `agy`.
- **Kit và dịch vụ AI** nằm ngoài app. App chỉ gọi tới chúng qua HTTP.

## Công nghệ đã chọn

| Phần | Chọn | Vì sao |
|---|---|---|
| Khung app desktop | **Tauri 2** | Bộ cài nhỏ (vài chục MB), ít RAM, một mã nguồn cho Mac và Windows, có sẵn ký số, tự cập nhật, đóng gói .dmg/.msi |
| Lõi | **Rust** | Nhanh, an toàn, chạy song song tốt khi gọi ffmpeg và nhiều tác vụ |
| Giao diện | **React 19 + TypeScript + Vite** | Nhiều thư viện, AI viết code React tốt |
| Kiểu dáng | **Tailwind CSS 4**, thành phần kiểu **shadcn/ui** (Radix), icon **Lucide** | Đẹp, đồng bộ, dễ chỉnh nền tối |
| Trạng thái | **Zustand** | Gọn, ít mã thừa |
| Kéo thả | **dnd-kit** | Sắp xếp cảnh trong storyboard |
| Timeline | **Konva** (react-konva) | Vẽ nhanh trên canvas |
| Chia khung | **react-resizable-panels** | Kéo giãn 4 vùng |
| Video | **ffmpeg** (cài ngoài) | Chuẩn công nghiệp, xử lý mọi định dạng |

**Phương án đã cân nhắc:** Electron cho video xem giống hệt nhau trên mọi máy nhưng app nặng khoảng 150 MB. Flutter ít thư viện timeline. .NET MAUI hay Avalonia yếu trên Mac. Điểm yếu của Tauri là WebView mỗi hệ điều hành hỗ trợ codec khác nhau, nên mọi clip đều được ffmpeg chuyển về H.264 trước khi phát.

## Cấu trúc thư mục mã nguồn

```
studio/
├─ src/                         Giao diện
│  ├─ app/                      Khung app: TopBar, bố cục
│  ├─ features/
│  │  ├─ idea/ script/ storyboard/ images/ motion/ film/   6 bước
│  │  ├─ sidebar/ inspector/ timeline/                     các vùng màn hình
│  │  ├─ settings/              Cài đặt nhà cung cấp, ô chọn AI
│  │  └─ workflow/              Danh sách bước, prompt hệ thống, tách cảnh, thanh tác vụ
│  ├─ providers/                Lớp provider chung + từng nhà cung cấp
│  ├─ services/                 generate.ts (gọi AI), assets.ts (lưu file, xuất phim)
│  ├─ store/                    project, jobs, settings
│  ├─ components/ui/            Nút, ô nhập, nhãn
│  └─ lib/                      Gọi lệnh Rust, HTTP, tiện ích
└─ src-tauri/                   Lõi Rust
   ├─ src/commands/             project.rs, media.rs, secrets.rs
   ├─ capabilities/default.json Quyền của app (địa chỉ mạng được phép gọi...)
   └─ tauri.conf.json           Cấu hình cửa sổ, đóng gói
```

## Các thư mục khác trong `OpenClipo/`

| Thư mục | Vai trò với app |
|---|---|
| `studio/` | Mã nguồn ứng dụng desktop Tauri v2 + React 19 (không đăng nhập, quản lý dự án, Keychain, `ffmpeg`, vòng đời sidecar) |
| `ai-media-kit/` | Python Sidecar thống nhất (FastAPI + WebSocket + SQLite) chạy Gemini Bridge (`:8775/:9775`), Flow Bridge (`:8776/:9776`) và Voice Colab (`:8777`), đóng gói thành binary độc lập bằng PyInstaller |
| `extension/` | Chrome Extension MV3 cầu nối trình duyệt thống nhất cho Gemini Web và Google Flow |
| `website/` | Trang chủ tĩnh HTML, CSS, JS song ngữ EN/VI chuẩn SEO (triển khai trên Cloudflare Pages, dẫn tải về GitHub Releases) |
| `docs/project/` | Tài liệu thiết kế hệ thống và các ADR |
