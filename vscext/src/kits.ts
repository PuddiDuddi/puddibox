import { Recipe } from './recipes';

// A kit is only a shortcut: it puts packages and commands into the same Dockerfile blocks that the
// user edits by hand, and names the domains its package manager needs. The Dockerfile stays the only
// source, so an image "has" a kit when everything of the kit is in it.
export interface Kit {
  id: string;
  name: string;
  /** What people type when they mean this kit, where Debian has no package of that name. */
  aliases: string[];
  packages: string[];
  commands: string[];
  /** Package registries, added to the allowlist of the project that uses the image. */
  domains: string[];
}

export const KITS: Kit[] = [
  { id: 'node', name: 'Node.js', aliases: ['node', 'node.js', 'js', 'javascript', 'typescript'], packages: ['nodejs', 'npm'], commands: [], domains: ['registry.npmjs.org'] },
  {
    // From uv, not from Debian: several versions side by side, and pip works without a venv.
    id: 'python',
    name: 'Python',
    aliases: ['python', 'python3', 'python3-pip', 'python3-venv', 'pip', 'pip3', 'uv', 'uvx'],
    packages: [],
    commands: [
      'curl -fsSL https://astral.sh/uv/install.sh | env UV_UNMANAGED_INSTALL=/usr/local/bin sh',
      'uv python install 3.12 3.13 && uv python install --default 3.12 && chmod -R a+rX /opt/uv-python',
    ],
    domains: ['pypi.org', 'files.pythonhosted.org'],
  },
  {
    id: 'cpp',
    name: 'C / C++', aliases: ['c', 'c++', 'cpp', 'gcc-c++'],
    packages: ['build-essential', 'cmake', 'ninja-build', 'gdb', 'pkg-config'],
    commands: [],
    domains: [],
  },
  { id: 'go', name: 'Go', aliases: ['go'], packages: ['golang'], commands: [], domains: ['proxy.golang.org', 'sum.golang.org'] },
  { id: 'rust', name: 'Rust', aliases: ['rust'], packages: ['rustc', 'cargo'], commands: [], domains: ['index.crates.io', 'static.crates.io'] },
  { id: 'java', name: 'Java', aliases: ['java', 'jdk', 'openjdk'], packages: ['default-jdk', 'maven'], commands: [], domains: ['repo.maven.apache.org'] },
  {
    // Not in Debian. install_location lets programs built with it find the runtime.
    id: 'dotnet',
    name: '.NET', aliases: ['dotnet', 'dotnet-sdk', 'csharp', 'net'],
    packages: ['libicu76'],
    commands: [
      'curl -fsSL -o /tmp/dotnet-install.sh https://dot.net/v1/dotnet-install.sh && bash /tmp/dotnet-install.sh --channel LTS --install-dir /opt/dotnet && rm /tmp/dotnet-install.sh',
      'mkdir -p /etc/dotnet && echo /opt/dotnet > /etc/dotnet/install_location && ln -s /opt/dotnet/dotnet /usr/local/bin/dotnet && dotnet --version',
    ],
    domains: ['api.nuget.org'],
  },
];

export function kitsOf(r: Recipe | undefined): Kit[] {
  if (!r) return [];
  const lines = r.commands.split('\n').map((l) => l.trim());
  return KITS.filter((k) => k.packages.every((p) => r.packages.includes(p)) && k.commands.every((c) => lines.includes(c)));
}

export function kitDomains(r: Recipe | undefined): string[] {
  return [...new Set(kitsOf(r).flatMap((k) => k.domains))];
}

/** One line for the dock and for "# description:": kits by name, then the other packages. */
export function recipeSummary(r: Recipe): string {
  const kits = kitsOf(r);
  const covered = new Set(kits.flatMap((k) => k.packages));
  const all = [...kits.map((k) => k.name), ...r.packages.filter((p) => !covered.has(p))];
  return all.length > 6 ? `${all.slice(0, 6).join(', ')} and ${all.length - 6} more` : all.join(', ') || 'Project tools';
}
