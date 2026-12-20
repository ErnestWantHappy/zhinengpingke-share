import { createApp } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import App from "./App.vue";
import Dashboard from "./views/Dashboard.vue";
import Classroom from "./views/Classroom.vue";
import Resources from "./views/Resources.vue";
import Templates from "./views/Templates.vue";
import Growth from "./views/Growth.vue";
import Ima from "./views/Ima.vue";
import Admin from "./views/Admin.vue";
import AdminLessons from "./views/AdminLessons.vue";
import Account from "./views/Account.vue";
import { state, ensureUser } from "./state";
import "./style.css";
const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", component: Dashboard },
    { path: "/lessons", component: Classroom },
    { path: "/lessons/:id", component: Classroom },
    { path: "/resources", component: Resources },
    { path: "/templates", component: Templates },
    { path: "/growth", component: Growth },
    { path: "/ima", component: Ima },
    { path: "/admin", component: Admin },
    { path: "/admin/lessons", component: AdminLessons },
    { path: "/admin/lessons/:id", component: AdminLessons },
    { path: "/account", component: Account },
  ],
});
// 管理控制台只有管理员能进；教研员从书签或前进后退进入时直接回工作台，
// 避免落到只有一句“当前账号无管理员权限”的空页面。
router.beforeEach(async (to) => {
  if (!to.path.startsWith("/admin")) return true;
  const user = await ensureUser().catch(() => null);
  if (user && user.role !== "admin") {
    state.notice = "管理控制台仅管理员可用";
    return { path: "/" };
  }
  return true;
});
createApp(App).use(router).mount("#app");
