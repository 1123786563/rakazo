import stylex from "@stylexjs/unplugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
export default defineConfig({ base: "./", plugins: [stylex.vite(), react()] });
