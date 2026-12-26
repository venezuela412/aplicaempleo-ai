import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Configurar Vite con proxy local para redirigir peticiones API al backend de forma limpia
export default defineConfig({
  plugins: [react()],
  server: {
    port: 3000,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true
      }
    }
  }
})
