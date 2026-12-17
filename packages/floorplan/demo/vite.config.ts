import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const server = { port: Number(process.env.PORT ?? 5303), strictPort: true }

export default defineConfig({ root: import.meta.dirname, plugins: [react()], server, preview: server })
