import { KITS } from './kits';

// Ready sets of domains for the Network page. A template is only a shortcut: it writes plain domains
// into the list of the project, and it is "on" when all of them are there.
// API hosts of the agents never belong here: sessions reach them through the API proxy.
export interface NetTemplate {
  id: string;
  name: string;
  group: 'Packages' | 'Agent documentation' | 'Documentation' | 'Code';
  domains: string[];
  /** Shown while the template is on. */
  note?: string;
}

const kit = (id: string): string[] => KITS.find((k) => k.id === id)?.domains ?? [];

export const NET_TEMPLATES: NetTemplate[] = [
  { id: 'npm', name: 'npm', group: 'Packages', domains: kit('node') },
  { id: 'python', name: 'pip / uv', group: 'Packages', domains: kit('python') },
  { id: 'cargo', name: 'Cargo', group: 'Packages', domains: kit('rust') },
  { id: 'go', name: 'Go modules', group: 'Packages', domains: kit('go') },
  { id: 'maven', name: 'Maven', group: 'Packages', domains: kit('java') },
  {
    id: 'gradle',
    name: 'Gradle',
    group: 'Packages',
    domains: [...kit('java'), 'plugins.gradle.org', 'plugins-artifacts.gradle.org', 'services.gradle.org'],
    note: 'Gradle: the wrapper (gradlew) downloads Gradle itself from GitHub, so it also needs the GitHub template.',
  },
  { id: 'nuget', name: 'NuGet', group: 'Packages', domains: kit('dotnet') },
  { id: 'gems', name: 'RubyGems', group: 'Packages', domains: ['rubygems.org', 'index.rubygems.org'] },
  { id: 'claude', name: 'Claude Code', group: 'Agent documentation', domains: ['code.claude.com'] },
  { id: 'codex', name: 'Codex', group: 'Agent documentation', domains: ['developers.openai.com', 'learn.chatgpt.com'] },
  { id: 'mdn', name: 'Web (MDN)', group: 'Documentation', domains: ['developer.mozilla.org'] },
  { id: 'pydocs', name: 'Python', group: 'Documentation', domains: ['docs.python.org'] },
  { id: 'rustdocs', name: 'Rust', group: 'Documentation', domains: ['doc.rust-lang.org', 'docs.rs'] },
  { id: 'godocs', name: 'Go', group: 'Documentation', domains: ['pkg.go.dev', 'go.dev'] },
  { id: 'msdocs', name: 'Microsoft Learn', group: 'Documentation', domains: ['learn.microsoft.com'] },
  {
    id: 'github',
    name: 'GitHub',
    group: 'Code',
    domains: ['github.com', 'api.github.com', 'codeload.github.com', 'raw.githubusercontent.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'],
    note: 'GitHub also accepts uploads: code from the project could be sent to a foreign account there.',
  },
];
