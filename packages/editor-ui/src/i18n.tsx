// Editor i18n foundation (R-N2): zh-CN default, en available. Game-content
// localization (M35) builds on the same string-table mechanism.
import { createContext, useContext, useState, type ReactNode } from 'react';

export type Locale = 'zh' | 'en';

const STRINGS: Record<string, Record<Locale, string>> = {
  'app.title': { zh: 'Aether Studio', en: 'Aether Studio' },
  'app.subtitle': { zh: 'AI 原生游戏引擎', en: 'AI-native game engine' },
  'panel.projects': { zh: '项目', en: 'Projects' },
  'panel.scenes': { zh: '场景', en: 'Scenes' },
  'panel.hierarchy': { zh: '层级', en: 'Hierarchy' },
  'panel.inspector': { zh: '检视器', en: 'Inspector' },
  'panel.assets': { zh: '资产', en: 'Assets' },
  'action.new': { zh: '新建', en: 'New' },
  'action.create': { zh: '创建', en: 'Create' },
  'action.delete': { zh: '删除', en: 'Delete' },
  'action.rename': { zh: '重命名', en: 'Rename' },
  'action.undo': { zh: '撤销', en: 'Undo' },
  'action.redo': { zh: '重做', en: 'Redo' },
  'action.save': { zh: '保存', en: 'Save' },
  'action.saveClose': { zh: '保存并关闭', en: 'Save & Close' },
  'action.addEntity': { zh: '添加实体', en: 'Add Entity' },
  'action.play': { zh: '运行', en: 'Play' },
  'action.stop': { zh: '停止', en: 'Stop' },
  'placeholder.projectName': { zh: '新项目名', en: 'Project name' },
  'placeholder.sceneName': { zh: '新场景名', en: 'Scene name' },
  'placeholder.entityName': { zh: '实体名', en: 'Entity name' },
  'placeholder.searchCommands': { zh: '搜索命令…', en: 'Search commands…' },
  'status.revision': { zh: '修订', en: 'Revision' },
  'status.committed': { zh: '已提交', en: 'Committed' },
  'status.rejected': { zh: '已拒绝', en: 'Rejected' },
  'status.writeBlocked': { zh: '场景写阻塞', en: 'Scene write-blocked' },
  'status.selectEntity': { zh: '在左侧选择一个实体查看组件。', en: 'Select an entity to inspect its components.' },
  'status.pickProject': { zh: '选择或新建项目与场景开始。', en: 'Select or create a project and scene to begin.' },
  'status.connecting': { zh: '正在连接后端…', en: 'Connecting to backend…' },
  'status.opened': { zh: '已打开场景', en: 'Scene opened' },
  'status.savedClosed': { zh: '场景已保存并关闭', en: 'Scene saved and closed' },
  'theme.dark': { zh: '深色', en: 'Dark' },
  'theme.light': { zh: '浅色', en: 'Light' },
  'update.available': { zh: '有新版本可用', en: 'Update available' },
  'update.detail': { zh: '当前 {current} → 最新 {latest}。可以不更新。', en: 'Current {current} -> latest {latest}. Updating is optional.' },
  'update.view': { zh: '查看', en: 'View' },
  'update.dismiss': { zh: '忽略', en: 'Dismiss' },
};

export function translate(locale: Locale, key: string): string {
  return STRINGS[key]?.[locale] ?? STRINGS[key]?.['zh'] ?? key;
}

interface I18nCtx { locale: Locale; setLocale: (l: Locale) => void; t: (key: string) => string }
const Ctx = createContext<I18nCtx>({ locale: 'zh', setLocale: () => undefined, t: (k) => translate('zh', k) });

export function I18nProvider({ children, initial = 'zh' }: { children: ReactNode; initial?: Locale }) {
  const [locale, setLocale] = useState<Locale>(() => {
    try { return (localStorage.getItem('aether-locale') as Locale) || initial; } catch { return initial; }
  });
  const set = (l: Locale) => {
    setLocale(l);
    try { localStorage.setItem('aether-locale', l); } catch { /* noop */ }
  };
  return <Ctx.Provider value={{ locale, setLocale: set, t: (k) => translate(locale, k) }}>{children}</Ctx.Provider>;
}

export function useI18n(): I18nCtx {
  return useContext(Ctx);
}
