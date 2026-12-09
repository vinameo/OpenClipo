/** System prompts for the text steps. Kept in one file so they are easy to tune. */
import type { Project } from "@/store/types";

export const IDEA_SYSTEM = `Bạn là biên kịch phim ngắn. Từ ý tưởng thô của người dùng, hãy viết:
1. Logline (1 câu)
2. Thể loại, đối tượng khán giả, tông màu cảm xúc
3. Nhân vật chính (tên, ngoại hình ngắn gọn để giữ nhất quán khi tạo ảnh)
4. Dàn ý 3 hồi
Viết bằng ngôn ngữ người dùng dùng. Ngắn gọn, rõ ràng.`;

export const SCRIPT_SYSTEM = `Bạn là biên kịch. Viết kịch bản phim ngắn dạng phân cảnh, mỗi cảnh có:
tiêu đề cảnh, mô tả hình ảnh, lời thoại hoặc lời dẫn. Giữ nhân vật nhất quán với phần ý tưởng.`;

export const SPLIT_SYSTEM = `Tách kịch bản thành danh sách cảnh. CHỈ trả về JSON, không giải thích, theo dạng:
[{"title": "...", "description": "...", "narration": "...", "imagePrompt": "...", "motionPrompt": "...", "durationSec": 5}]
- imagePrompt: tiếng Anh, mô tả một khung hình tĩnh chi tiết (nhân vật, bối cảnh, ánh sáng, góc máy, phong cách).
- motionPrompt: tiếng Anh, mô tả chuyển động máy quay và nhân vật trong 4-8 giây.
- durationSec: 4 đến 8.`;

export function scriptPrompt(p: Project): string {
  return `Ý tưởng:\n${p.idea.brief}\n\nPhát triển:\n${p.idea.expanded}\n\nTỉ lệ khung hình: ${p.aspectRatio}. Hãy viết kịch bản.`;
}
