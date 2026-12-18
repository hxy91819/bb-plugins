interface ModuleRule {
  title: string;
  summary: string;
  patterns: readonly RegExp[];
}

const MODULE_RULES: readonly ModuleRule[] = [
  {
    title: "基础架构与工程配置",
    summary: "仓库初始化、核心架构、数据模型、依赖管理与运行时底座",
    patterns: [
      /\b(init|setup|bootstrap|scaffold|arch|schema|db|database|sqlite|migration|config|monorepo|sdk|api|server|daemon|infra)\b/iu,
      /(初始化|架构|搭建|底座|数据库|表结构|配置|后端|接口|服务端|依赖|工作区)/u,
    ],
  },
  {
    title: "认证、安全与权限管理",
    summary: "登录流程、会话凭证、Token 刷新与权限隔离",
    patterns: [
      /\b(auth|oauth|login|logout|token|jwt|session|permission|rbac|security|secret|key)\b/iu,
      /(认证|鉴权|登录|权限|密钥|令牌|安全|账号)/u,
    ],
  },
  {
    title: "交互界面与设计体验",
    summary: "页面布局、组件交互、主题样式、导航与响应式体验",
    patterns: [
      /\b(ui|ux|css|style|theme|dark|layout|sidebar|modal|dialog|icon|onboarding|design|button|nav|view|page|component)\b/iu,
      /(界面|样式|布局|主题|侧边栏|弹窗|图标|引导|交互|组件|原型|页面|视图|折叠|富文本|文档)/u,
    ],
  },
  {
    title: "多语言与本地化",
    summary: "国际化架构、语言切换、翻译词库与区域格式",
    patterns: [
      /\b(i18n|l10n|locale|locales|translation|translate|language|zh-cn|zh-tw)\b/iu,
      /(多语言|国际化|翻译|本地化|语言|繁体|简体)/u,
    ],
  },
  {
    title: "插件生态与自动化能力",
    summary: "插件扩展、工作流编排、定时任务与外部工具集成",
    patterns: [
      /\b(plugin|extension|mcp|skill|workflow|automation|cron|hook|agent|provider|tool)\b/iu,
      /(插件|扩展|工作流|自动化|定时|技能|模型|工具)/u,
    ],
  },
  {
    title: "质量保障、CI 与发布",
    summary: "单元测试、端到端验证、CI 门禁、兼容性检查与打包发布",
    patterns: [
      /\b(test|vitest|ci|lint|typecheck|build|release|deploy|dmg|safari|bug|fix|perf|benchmark|review)\b/iu,
      /(测试|单测|门禁|构建|打包|发布|修复|排错|报错|性能|评审|兼容)/u,
    ],
  },
];

export const DEFAULT_MODULE_TITLE = "核心功能演进";
export const DEFAULT_MODULE_SUMMARY =
  "按时间先后记录项目推进中的主要功能探索与实现会话";

const CJK_PATTERN = /[\u4e00-\u9fff]/u;
const TERMINAL_PUNCTUATION_PATTERN = /[。.!?！？…]$/u;
const CONVENTIONAL_PREFIX_PATTERN =
  /^(?:feat|fix|refactor|docs|chore|test|style|perf|build|ci)(?:\(([^)]+)\))?:\s*/iu;

export interface ClassifiedModule {
  title: string;
  summary: string;
}

export function classifyModuleForThread(args: {
  title: string;
  sectionName?: string | null;
}): ClassifiedModule {
  const trimmedSection = args.sectionName?.trim();
  if (trimmedSection) {
    return {
      title: trimmedSection,
      summary: `来自「${trimmedSection}」分组的会话记录`,
    };
  }

  const conventionalMatch = CONVENTIONAL_PREFIX_PATTERN.exec(args.title.trim());
  const scope = conventionalMatch?.[1]?.trim();

  const text = `${scope ?? ""} ${args.title}`;
  for (const rule of MODULE_RULES) {
    if (rule.patterns.some((pattern) => pattern.test(text))) {
      return { title: rule.title, summary: rule.summary };
    }
  }

  if (scope) {
    return {
      title: `${scope} 模块`,
      summary: `围绕 ${scope} 的演进与改动记录`,
    };
  }

  return {
    title: DEFAULT_MODULE_TITLE,
    summary: DEFAULT_MODULE_SUMMARY,
  };
}

export function formatChronicleSentence(rawText: string): string {
  const singleLine = rawText.replace(/\s+/gu, " ").trim();
  if (!singleLine) return "未命名开发记录。";
  const withoutPrefix = singleLine.replace(CONVENTIONAL_PREFIX_PATTERN, "");
  const core = withoutPrefix.length >= 4 ? withoutPrefix : singleLine;
  const clipped = core.length > 140 ? `${core.slice(0, 139)}…` : core;
  if (TERMINAL_PUNCTUATION_PATTERN.test(clipped)) {
    return clipped;
  }
  return CJK_PATTERN.test(clipped) ? `${clipped}。` : `${clipped}.`;
}
