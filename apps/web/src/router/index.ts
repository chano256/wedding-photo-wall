import { createRouter, createWebHistory } from 'vue-router';

export default createRouter({
  history: createWebHistory(),
  routes: [
    // Venue screen (also aliased at /display for multi-screen bookmarks & kiosk scripts).
    { path: '/', alias: '/display', name: 'display', component: () => import('../views/DisplayView.vue') },
    // System status & quick links page.
    { path: '/health', name: 'health', component: () => import('../views/HomeView.vue') },
    // Guest upload page, reached by scanning the QR on a table card.
    { path: '/t/:code', name: 'upload', component: () => import('../views/UploadView.vue'), props: true },
    // Moderation / settings for the helper running the night (protected by a passcode).
    { path: '/admin', name: 'admin', component: () => import('../views/AdminView.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
});
