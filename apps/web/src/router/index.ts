import { createRouter, createWebHistory } from 'vue-router';

export default createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'home', component: () => import('../views/HomeView.vue') },
    // Guest upload page, reached by scanning the QR on a table card.
    { path: '/t/:code', name: 'upload', component: () => import('../views/UploadView.vue'), props: true },
    // Moderation / settings for the helper running the night. Real access control lands in Phase 3.
    { path: '/admin/:secret', name: 'admin', component: () => import('../views/AdminView.vue'), props: true },
    // Venue screen.
    { path: '/display', name: 'display', component: () => import('../views/DisplayView.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
});
