# 05. Mô hình dữ liệu

## Thư mục dự án trên đĩa

Mỗi phim là một thư mục, mang sang máy khác hay sao lưu đều dễ:

```
Chú cáo và ngôi sao/
├─ project.json        toàn bộ trạng thái dự án
├─ assets/
│  ├─ images/          ảnh đã tạo hoặc nhập
│  ├─ video/           clip đã tạo
│  └─ audio/           giọng đọc, nhạc, tiếng động
└─ renders/            bản preview và phim xuất ra
```

Khi chưa chọn thư mục, dự án tự lưu trong bộ nhớ của app (localStorage) để không mất.

## `project.json`

```jsonc
{
  "version": 1,
  "name": "Chú cáo và ngôi sao",
  "root": "/Users/kai/Films/Chú cáo và ngôi sao",
  "aspectRatio": "16:9",                    // 16:9 | 9:16 | 1:1 | 4:3 | 3:4
  "idea":   { "brief": "mô tả ngắn", "expanded": "AI phát triển" },
  "script": "kịch bản đầy đủ",
  "scenes": [ /* xem Scene bên dưới */ ],
  "providers": {                            // AI dùng cho từng loại việc
    "text":   { "providerId": "gemini-kit", "model": "hydrogen" },
    "image":  { "providerId": "gemini-kit", "model": "hydrogen" },
    "video":  { "providerId": "flowkit",    "model": "omni_flash" },
    "speech": { "providerId": "voice-kit",  "model": "omnivoice" }
  },
  "updatedAt": "2026-12-04T10:40:00Z"
}
```

### Scene (một cảnh)

| Trường | Kiểu | Ý nghĩa |
|---|---|---|
| `id` | chuỗi | Mã cảnh, ví dụ `scene_1a2b3c4d` |
| `title` | chuỗi | Tên cảnh |
| `description` | chuỗi | Chuyện gì xảy ra (chữ trên storyboard) |
| `narration` | chuỗi | Lời dẫn hoặc thoại, dùng để tạo giọng đọc |
| `imagePrompt` | chuỗi | Prompt tiếng Anh cho khung hình |
| `motionPrompt` | chuỗi | Prompt tiếng Anh cho chuyển động 4 đến 8 giây |
| `durationSec` | số | Thời lượng trên timeline |
| `image`, `video`, `voice` | AssetRef (tuỳ chọn) | File đã tạo |

### AssetRef (một file đã tạo)

| Trường | Ý nghĩa |
|---|---|
| `mime` | Loại file: `image/png`, `video/mp4`, `audio/wav`... |
| `url` | Link nhà cung cấp trả về, hoặc link nội bộ tới file đã lưu |
| `path` | Đường dẫn trên máy sau khi lưu vào `assets/` |
| `providerId` | Nhà cung cấp đã tạo ra file |
| `createdAt` | Thời điểm tạo |

**Lưu ý hiện tại:** ảnh trả về dạng base64 (OpenAI, Gemini API) đang nằm thẳng trong `project.json` cho tới khi xuất phim. Việc nên làm tiếp: lưu ngay vào `assets/` để file dự án nhẹ (xem tài liệu 08).

## Dữ liệu không nằm trong dự án

| Dữ liệu | Nơi lưu | Vì sao |
|---|---|---|
| API key | Keychain (Mac), Credential Manager (Windows), dịch vụ `com.openclipo.app` | Không lộ khi chia sẻ thư mục dự án |
| Địa chỉ API tuỳ chỉnh của từng nhà cung cấp | Cài đặt app (localStorage `openclipo.settings`) | Dùng chung cho mọi dự án |
| Tác vụ AI đang chạy | Bộ nhớ (mất khi tắt app) | Chỉ để theo dõi |
