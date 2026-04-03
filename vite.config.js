import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// ⚠️  Verander 'garmin-workout-builder' naar de naam van jouw GitHub repo
export default defineConfig({
  plugins: [react()],
  base: '/garmin-workout-builder/',
})
