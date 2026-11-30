import {createRoot} from 'react-dom/client';
import {App} from './app';
import './style.css';
import './studio.css';
import './themes.css';
import './workspace-layout.css';
import './writing-workspace.css';
import './home-workspace.css';

// 用单个 React 根挂载工作台。
createRoot(document.getElementById('root')!).render(<App/>);

import './image-workspace.css';
