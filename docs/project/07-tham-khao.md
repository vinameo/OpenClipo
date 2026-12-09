# 07. Tài liệu tham khảo

## Khung app và giao diện
- Tauri 2: https://v2.tauri.app
- Cài đặt môi trường cho Tauri (Mac, Windows): https://v2.tauri.app/start/prerequisites/
- Gọi lệnh Rust từ giao diện: https://v2.tauri.app/develop/calling-rust/
- Quyền và capabilities: https://v2.tauri.app/security/capabilities/
- Plugin HTTP: https://v2.tauri.app/plugin/http-client/
- React: https://react.dev
- Vite: https://vite.dev
- Tailwind CSS: https://tailwindcss.com
- shadcn/ui: https://ui.shadcn.com
- Lucide icons: https://lucide.dev
- Zustand: https://zustand.docs.pmnd.rs
- dnd-kit: https://dndkit.com
- Konva: https://konvajs.org
- react-resizable-panels: https://github.com/bvaughn/react-resizable-panels

## Xử lý video
- ffmpeg: https://ffmpeg.org/documentation.html
- Ghép clip (concat filter): https://trac.ffmpeg.org/wiki/Concatenate

## Nhà cung cấp AI
- OpenAI models: https://platform.openai.com/docs/models
- Gemini API models: https://ai.google.dev/gemini-api/docs/models
- Anthropic Claude models: https://docs.claude.com/en/docs/about-claude/models
- Black Forest Labs (Flux): https://docs.bfl.ai
- Kling AI: https://app.klingai.com/global/dev/document-api

Tên model thay đổi thường xuyên. Tại thời điểm viết (12/2026), tài liệu các hãng đang trong giai đoạn chuyển đổi: ví dụ Veo 3.1 trên Gemini API đã ngừng ngày 22/10/2026 và được thay bằng Gemini Omni Flash. Luôn kiểm tra lại ở trang của hãng.

## Agent
- Agent Client Protocol (ACP): https://agentclientprotocol.com
- `agy --help` trên máy để xem các tuỳ chọn của bản đang cài

## Công cụ sẵn có trong `OpenClipo/`
- `flowkit/ARCHITECTURE.md`, `flowkit/skills/`: cách flowkit điều khiển Google Flow
- `gemini-kit/docs/00-overview.md` đến `04-...`: thiết kế gemini-kit
- `voice-colab-kit/server/api/tts.py`: API tạo giọng đọc
