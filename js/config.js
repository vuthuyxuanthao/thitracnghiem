/**
 * Cấu hình kết nối máy chủ:
 * - Để trống '' khi chạy trực tiếp bằng Node.js cục bộ (npm start / start.bat).
 * - Dán đường dẫn Web App Google Apps Script ('https://script.google.com/macros/s/.../exec')
 *   khi đưa lên GitHub Pages / Cloudflare Pages để lưu toàn bộ dữ liệu vào Google Sheets.
 */
export const APP_CONFIG = {
    GAS_WEB_APP_URL: 'https://script.google.com/macros/s/AKfycbzVg4Cxp2LZ1ZS9CtOylahK8k-Rl5LFnHlqLOjnkxydjzLhFrnz4Pu7qPy2pwBhkXj8Ew/exec',
};
