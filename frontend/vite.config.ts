import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5175,
    proxy: {
      '/albums': 'http://localhost:8085',
      '/tracks': 'http://localhost:8085',
      '/artists': 'http://localhost:8085',
      '/api': 'http://localhost:8085',
      '/users': 'http://localhost:8085',
      '/auth': 'http://localhost:8085',
      '/catalog': 'http://localhost:8085',
      '/musicbrainz': 'http://localhost:8085',
      '/health': 'http://localhost:8085',
      '/app': 'http://localhost:8085',
      '/social-ws': {
        target: 'http://localhost:8085',
        ws: true,
      },
      '/notification-ws': {
        target: 'http://localhost:8085',
        ws: true,
      },
    },
  },
})
