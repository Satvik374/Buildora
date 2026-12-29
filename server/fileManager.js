import fs from 'fs';
import path from 'path';

export const PROJECTS_DIR = path.resolve(process.cwd(), 'projects');
const PROJECT_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

if (!fs.existsSync(PROJECTS_DIR)) {
  fs.mkdirSync(PROJECTS_DIR, { recursive: true });
}

function assertInside(rootPath, targetPath) {
  const root = path.resolve(rootPath);
  const target = path.resolve(targetPath);
  const relative = path.relative(root, target);

  if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
    return target;
  }

  throw new Error('Path escapes the project directory');
}

// Lexical checks alone do not confine anything once a symlink exists inside
// the project (a cloned/generated project can contain one, and the AI's
// terminal can create one): projects/demo/link -> /home/user/.ssh would make
// every file API read and write outside the project. Resolve the deepest
// existing ancestor with realpath and require the result to stay inside the
// real project root. The not-yet-existing tail cannot contain symlinks, so
// appending it to the verified ancestor is safe.
function realpathIfExists(targetPath) {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return null;
  }
}

function assertRealInside(rootPath, targetPath) {
  const realRoot = realpathIfExists(rootPath) || path.resolve(rootPath);
  let ancestor = path.resolve(targetPath);
  const tail = [];

  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    tail.unshift(path.basename(ancestor));
    ancestor = parent;
  }

  const realAncestor = realpathIfExists(ancestor) || ancestor;
  const realTarget = tail.length ? path.join(realAncestor, ...tail) : realAncestor;
  assertInside(realRoot, realTarget);
  return realTarget;
}

export function getProjectPath(projectName = 'default') {
  const normalizedName = String(projectName || 'default').trim();

  if (!PROJECT_NAME_PATTERN.test(normalizedName) || normalizedName.includes('..')) {
    throw new Error('Invalid project name');
  }

  const projectDir = assertInside(PROJECTS_DIR, path.join(PROJECTS_DIR, normalizedName));
  // A project directory that is itself a symlink must still land inside
  // the projects root.
  if (fs.existsSync(projectDir)) {
    assertRealInside(PROJECTS_DIR, projectDir);
  }
  return projectDir;
}

export function resolveProjectPath(projectName, relativePath = '.') {
  const projectDir = getProjectPath(projectName);
  const cleanRelativePath = String(relativePath || '.').replace(/^[/\\]+/, '');
  const fullPath = path.resolve(projectDir, cleanRelativePath);

  assertInside(projectDir, fullPath);
  assertRealInside(projectDir, fullPath);
  return fullPath;
}

export function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

export function listFiles(dirPath, relativeTo = dirPath) {
  const results = [];
  if (!fs.existsSync(dirPath)) return results;

  const items = fs.readdirSync(dirPath);
  for (const item of items) {
    if (item === 'node_modules' || item === '.git') continue;
    const fullPath = path.join(dirPath, item);
    const relPath = path.relative(relativeTo, fullPath).replace(/\\/g, '/');
    const stat = fs.lstatSync(fullPath);
    if (stat.isSymbolicLink()) {
      // Never descend into or expose symlinks that leave the project tree;
      // an in-project link is listed as a plain file entry.
      try {
        assertRealInside(relativeTo, fullPath);
      } catch {
        continue;
      }
      const targetStat = fs.statSync(fullPath);
      results.push({ name: item, path: relPath, type: 'file', size: targetStat.size });
    } else if (stat.isDirectory()) {
      results.push({ name: item, path: relPath, type: 'directory' });
      results.push(...listFiles(fullPath, relativeTo));
    } else {
      results.push({ name: item, path: relPath, type: 'file', size: stat.size });
    }
  }
  return results;
}

export function readFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, 'utf-8');
}

export function writeFile(filePath, content) {
  const dir = path.dirname(filePath);
  ensureDir(dir);
  fs.writeFileSync(filePath, content, 'utf-8');
}

export function deleteFile(filePath) {
  if (fs.existsSync(filePath)) {
    // lstat: deleting a symlink removes the link, never its target tree.
    const stat = fs.lstatSync(filePath);
    if (stat.isDirectory()) {
      fs.rmSync(filePath, { recursive: true });
    } else {
      fs.unlinkSync(filePath);
    }
    return true;
  }
  return false;
}

export function editFile(filePath, searchContent, replaceContent) {
  if (!fs.existsSync(filePath)) return false;
  let content = fs.readFileSync(filePath, 'utf-8');
  
  if (content.includes(searchContent)) {
    content = content.replace(searchContent, replaceContent);
    fs.writeFileSync(filePath, content, 'utf-8');
    return true;
  }

  // Fallback: line-ending normalized match
  const normContent = content.replace(/\r\n/g, '\n');
  const normSearch = searchContent.replace(/\r\n/g, '\n');
  if (normContent.includes(normSearch)) {
    const updatedNorm = normContent.replace(normSearch, replaceContent.replace(/\r\n/g, '\n'));
    fs.writeFileSync(filePath, updatedNorm, 'utf-8');
    return true;
  }
  
  return false;
}

export function createFolder(folderPath) {
  ensureDir(folderPath);
  return true;
}
