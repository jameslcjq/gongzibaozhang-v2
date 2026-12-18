/// <reference types="vite/client" />

// 这个相对路径必须指到 src/preload/preload。本文件在 src/renderer/src/ 下，
// 原先写的是 ../../../preload/preload —— 多了一级，指向不存在的 app/preload/preload。
// tsconfig 开着 skipLibCheck，.d.ts 里的解析失败不报错，于是 SalaryApi 静默变成 any，
// 整个渲染层几百处 window.salaryApi.* 全部不受类型检查（一路把参数写错也不会红）。
// 路径改对后只暴露出一处真实不一致（recorderDevTools 的 RecorderApi），已修。
import type { SalaryApi } from '../../preload/preload'

declare global {
  interface Window {
    salaryApi: SalaryApi
  }
}
