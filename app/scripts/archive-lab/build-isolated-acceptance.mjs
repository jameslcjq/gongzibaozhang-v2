import {build} from 'esbuild'
import {resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
// The validation executable cannot resolve live application paths or write export files.
// Only the pure local getArchiveBatchPublishState entry point is used.
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..','..')
await build({
  entryPoints:[resolve(root,'scripts/archive-lab/acceptance-isolated.ts')],
  outfile:resolve(root,'.tmp/isolated-archive-acceptance-2.7.18-final.cjs'),
  bundle:true,platform:'node',format:'cjs',external:['better-sqlite3','electron'],
  plugins:[{name:'isolated-no-application-paths',setup(b){
    b.onResolve({filter:/^\.\.\/config\/paths$/},()=>({path:'paths',namespace:'isolated'}))
    b.onLoad({filter:/.*/,namespace:'isolated'},()=>({contents:"export const dataRoot=''; export function getUniqueDataOutputPath(){throw Error('Export disabled in isolated acceptance')}",loader:'js'}))
  }}]
})
