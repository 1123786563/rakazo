import {defineConfig} from "vite";
import react from "@vitejs/plugin-react";
import stylex from "@stylexjs/unplugin";
export default defineConfig({ base:"./", plugins:[stylex.vite(), react()] });
