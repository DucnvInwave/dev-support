// Pure data shared by the server and the stdio bridge: no imports, so the bridge
// can list tools even while Devkit is closed.

export const SERVER_NAME = 'devkit';
export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26'];
export const INSTRUCTIONS = 'Devkit là bộ công cụ local cho Developer/QC: Android (ADB), Firebase DebugView, upload Crashlytics symbols và đo hiệu năng iOS/Android. Gọi devkit_status trước để biết thiết bị đang kết nối. Tác vụ chạy lâu trả về job_id; dùng job_get để xem kết quả, mỗi lần hỏi cách nhau vài giây. Tool [Điều khiển] và [Gửi ra ngoài] chỉ chạy khi người dùng đã bật quyền tương ứng trong Devkit → MCP Server.';

export const GROUP_LABELS = { read: 'Đọc', control: 'Điều khiển', external: 'Gửi ra ngoài' };

const string = (description, extra = {}) => ({ type: 'string', description, ...extra });
const integer = (description, minimum, maximum) => ({ type: 'integer', description, minimum, maximum });
const object = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const device = string('Serial thiết bị (Android) hoặc UDID (iOS). Bỏ trống khi chỉ có một thiết bị đang kết nối.', { maxLength: 160 });
const platform = string('Nền tảng: "android" hoặc "ios".', { maxLength: 16 });
const sessionId = description => string(description, { pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' });

const annotations = {
  read: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  control: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  external: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
};

const tool = (name, group, title, description, inputSchema, overrides = {}) => ({
  name, group, title,
  description: `[${GROUP_LABELS[group]}] ${description}`,
  inputSchema,
  annotations: { title, ...annotations[group], ...overrides }
});

export const TOOLS = [
  tool('devkit_status', 'read', 'Trạng thái Devkit', 'Phiên bản Devkit, hệ điều hành, ADB/Firebase CLI đã tìm thấy chưa, danh sách thiết bị Android (serial, trạng thái, model), job và phiên đo đang chạy.', object()),
  tool('debugview_get', 'read', 'Xem Firebase DebugView', 'Đọc package đang bật Firebase DebugView trên thiết bị Android (giá trị ".none." nghĩa là đang tắt).', object({ device })),
  tool('debugview_set', 'control', 'Bật Firebase DebugView', 'Bật Firebase DebugView cho một package trên thiết bị Android, chờ xác nhận bằng getprop rồi mới trả kết quả.', object({ package: string('Package Android, ví dụ com.amanotes.pamadancingroad.', { maxLength: 255 }), device }, ['package']), { idempotentHint: true }),
  tool('debugview_clear', 'control', 'Tắt Firebase DebugView', 'Tắt Firebase DebugView trên thiết bị Android (đặt lại ".none.").', object({ device }), { idempotentHint: true }),
  tool('symbols_upload', 'external', 'Upload Crashlytics symbols', 'Upload file native symbols .zip (đường dẫn tuyệt đối trên máy này, tối đa 1 GB) lên Firebase Crashlytics bằng Firebase CLI. Trả về job_id ngay; dùng job_get để theo dõi. File gốc không bị xóa.', object({ zip_path: string('Đường dẫn tuyệt đối tới file .zip.', { maxLength: 2048 }), app_id: string('Firebase App ID Android, ví dụ 1:123:android:abc. Bỏ trống để dùng App ID trong Cài đặt Devkit.', { maxLength: 200 }) }, ['zip_path'])),
  tool('jobs_list', 'read', 'Lịch sử thao tác', 'Danh sách job gần nhất (không kèm log): id, loại, tiêu đề, trạng thái, nguồn (ui/mcp), thời gian.', object({ limit: integer('Số job tối đa, mặc định 20.', 1, 100) })),
  tool('job_get', 'read', 'Chi tiết job', 'Trạng thái và phần cuối log của một job.', object({ job_id: string('Mã job.', { maxLength: 64 }), tail_lines: integer('Số dòng log cuối, mặc định 100, tối đa 1000.', 1, 1000) }, ['job_id'])),
  tool('perf_list_apps', 'read', 'Danh sách app', 'Liệt kê app cài trên thiết bị để chọn bundle ID / package khi đo hiệu năng.', object({ platform, device }, ['platform'])),
  tool('perf_start', 'control', 'Bắt đầu đo hiệu năng', 'Bắt đầu một phiên đo hiệu năng (CPU, bộ nhớ, FPS…) cho app đang chạy trên thiết bị. Chỉ một phiên tại một thời điểm, dùng chung với giao diện Devkit.', object({ platform, bundle: string('Bundle ID (iOS) hoặc package (Android) của app đang mở.', { maxLength: 255 }), device, note: string('Ghi chú kịch bản, tối đa 500 ký tự.', { maxLength: 500 }) }, ['platform', 'bundle'])),
  tool('perf_marker', 'control', 'Đặt marker', 'Đánh dấu một mốc trong phiên đo đang ghi, ví dụ "Start Gameplay", "Load Scene", "Show Ads".', object({ label: string('Tên marker, 1–100 ký tự.', { maxLength: 100 }) }, ['label'])),
  tool('perf_stop', 'control', 'Dừng đo hiệu năng', 'Dừng phiên đo đang ghi và trả về tóm tắt phiên.', object(), { idempotentHint: true }),
  tool('perf_live', 'read', 'Số liệu trực tiếp', 'Số liệu gọn của phiên đang ghi: giá trị mới nhất và trung bình 10 giây gần nhất của mỗi metric, cùng các marker. Không trả toàn bộ mẫu.', object()),
  tool('perf_sessions', 'read', 'Danh sách phiên đo', 'Các phiên đo hiệu năng đã lưu, mới nhất trước.', object({ limit: integer('Số phiên tối đa, mặc định 20.', 1, 100) })),
  tool('perf_summary', 'read', 'Tóm tắt phiên đo', 'Thống kê đã tóm tắt (min/mean/median/p95/max, coverage) của từng metric, nhận xét và marker của một phiên đã kết thúc.', object({ session_id: sessionId('Mã phiên đo.') }, ['session_id'])),
  tool('perf_compare', 'read', 'So sánh hai phiên đo', 'So sánh mean/p95/max từng metric giữa hai phiên đã kết thúc, kèm chênh lệch tuyệt đối và phần trăm (B so với A).', object({ session_a: sessionId('Phiên gốc (A).'), session_b: sessionId('Phiên so sánh (B).') }, ['session_a', 'session_b'])),
  tool('config_read', 'read', 'Đọc cấu hình Claude/Codex', 'Đọc file cấu hình Claude Code hoặc Codex trên máy này. Giá trị bí mật (token, key, password…) được ẩn. Không có tool ghi file cấu hình.', object({ id: string('File cần đọc.', { enum: ['claude-json', 'claude-settings', 'codex-config', 'codex-auth'] }) }, ['id']))
];

/** Sample requests shown in Devkit (not sent to agents). */
export const EXAMPLES = {
  "devkit_status": "Kiểm tra Devkit đang thấy những điện thoại nào.",
  "debugview_get": "DebugView trên máy test đang bật cho app nào?",
  "debugview_set": "Bật Firebase DebugView cho com.amanotes.pamadancingroad.",
  "debugview_clear": "Tắt Firebase DebugView trên điện thoại.",
  "symbols_upload": "Upload D:\\build\\symbols.zip lên Crashlytics rồi báo kết quả.",
  "jobs_list": "Liệt kê 5 thao tác gần nhất trong Devkit.",
  "job_get": "Xem log của lần upload symbols vừa rồi.",
  "perf_list_apps": "Liệt kê app trên điện thoại Android để chọn app cần đo.",
  "perf_start": "Đo hiệu năng Dancing Road trên Android, ghi chú \"Gameplay 10 bài\".",
  "perf_marker": "Đặt marker \"Show Ads\".",
  "perf_stop": "Dừng phiên đo và tóm tắt kết quả.",
  "perf_live": "CPU và FPS hiện tại của phiên đang đo là bao nhiêu?",
  "perf_sessions": "Liệt kê các phiên đo hiệu năng gần đây.",
  "perf_summary": "Tóm tắt phiên đo mới nhất, có điểm nào đáng lo không?",
  "perf_compare": "So sánh hai phiên đo gần nhất, build mới có nặng hơn không?",
  "config_read": "Đọc ~/.codex/config.toml xem đang cấu hình MCP server nào."
};

export const RESOURCE_TEMPLATES = [
  { uriTemplate: 'devkit://perf/session/{id}', name: 'perf-session', title: 'Phiên đo hiệu năng', description: 'Tóm tắt một phiên đo đã kết thúc (giống perf_summary).', mimeType: 'application/json' },
  { uriTemplate: 'devkit://jobs/{id}/log', name: 'job-log', title: 'Log job', description: 'Toàn bộ log của một job trong Lịch sử thao tác.', mimeType: 'text/plain' }
];

/** Tool details for the Devkit MCP page: group, plain description, parameters and an example request. */
export const toolGuide = () => TOOLS.map(({ name, title, group, description, inputSchema }) => ({
  name, title, group,
  description: description.replace(/^\[[^\]]+\] /, ''),
  params: Object.entries(inputSchema.properties || {}).map(([key, rule]) => ({ name: key, required: (inputSchema.required || []).includes(key), description: rule.description || '', enum: rule.enum })),
  example: EXAMPLES[name] || ''
}));

/** Tool list as sent in tools/list (without Devkit-only fields). */
export const toolList = () => TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }));
