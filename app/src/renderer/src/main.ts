import { createApp } from 'vue'
import { ElLoading } from 'element-plus'
import { createPinia } from 'pinia'
import { createRouter, createWebHashHistory } from 'vue-router'
// 按需引入 Element Plus：模板组件与显式 import 的样式由 unplugin 自动注入（见 vite.config.mts）。
// 这里只保留全局基座样式（CSS 变量 / reset）。zh-CN 语言包改由 App.vue 的 <el-config-provider> 提供。
import 'element-plus/theme-chalk/base.css'
import './styles/base.css'
import './styles/index.scss'
import App from './App.vue'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [{ path: '/:pathMatch(.*)*', component: { template: '<span />' } }]
})

const app = createApp(App)
app.use(createPinia())
app.use(router)
// v-loading 是指令，模板组件解析器不会自动注册；用 ElLoading 服务插件挂上 v-loading 指令
// （其样式 loading/style/css 由 unplugin-element-plus 注入）。
app.use(ElLoading)
app.mount('#app')
