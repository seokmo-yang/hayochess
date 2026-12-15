import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages 서브경로 배포 및 Cloudflare Pages/Vercel 모두 호환되도록 상대 경로(base: './') 사용
export default defineConfig({
  base: './',
  plugins: [react()],
});
