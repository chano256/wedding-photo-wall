import { createRouter, createWebHistory } from 'vue-router';

export default createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'home', component: () => import('../views/HomeView.vue') },
    // Guest upload page, reached by scanning the QR on a table card.
    { path: '/t/:code', name: 'upload', component: () => import('../views/UploadView.vue'), props: true },
    // Moderation / settings for the helper running the night (protected by a passcode).
    { path: '/admin', name: 'admin', component: () => import('../views/AdminView.vue') },
    // Older bookmarks had a secret segment (/admin/<secret>); it is no longer used.
    { path: '/admin/:rest(.*)*', redirect: '/admin' },
    // Venue screen.
    { path: '/display', name: 'display', component: () => import('../views/DisplayView.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
});
