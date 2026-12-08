import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

export function packageManifestPaths(root) {
  const workspaces = ['apps', 'packages'].flatMap((workspaceDir) => {
    const directory = path.join(root, workspaceDir);
    if (!existsSync(directory)) return [];
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(directory, entry.name, 'package.json'));
  });
  return [path.join(root, 'package.json'), ...workspaces.toSorted()];
}
