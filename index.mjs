// The entry OpenCode 2 looks for in a plugin folder: some versions do not read package.json there,
// only <folder>/server and <folder>/index. `kairos-mem setup --client opencode` writes this folder.
export { default } from './opencode/kairos-mem.mjs';
