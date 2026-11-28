import './styles.css';
import { App } from './ui/app';
import { store } from './store/store';

const root = document.getElementById('app');
if (!root) throw new Error('#app missing');

// theme: follow the host when it sets a theme, otherwise honour the OS
const applyTheme = () => {
  const rootEl = document.documentElement;
  if (!rootEl.hasAttribute('data-theme') && !rootEl.classList.contains('dark')) {
    const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    rootEl.classList.toggle('dark', !!dark);
  }
};
applyTheme();
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);

const app = new App(root);
void app.start();

// expose for the smoke test / debugging
const w = window as unknown as { __app: App; __store: typeof store };
w.__app = app;
w.__store = store;
