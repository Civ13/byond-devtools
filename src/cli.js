#!/usr/bin/env node
import { boundedJson } from './json.js';
import { parseDmm } from './dmm.js';
import { readProjectFile, readProjectBytes, inspectDme, loadProjectTypes } from './project.js';
import { parseTypeTree, resolveVar, collectDefines, lintMap } from './typetree.js';
import { overrideAssignments } from './world.js';
import { decodeDmi } from './dmi.js';
import { loadRenderer, renderMap } from './render-project.js';
import { JOIN_PROFILE_NAMES } from './joins.js';
import { HEIGHT_MODES } from './heights.js';
import { editMapFile, resizeMapFile, stepMapFile } from './edit-project.js';
import { loadDiff, renderDiff } from './diff-project.js';
import { diffRegion } from './diff.js';
import { extractPrefab, placePrefab, validatePrefab } from './prefab.js';
import { findGenerators, markTiles, GENERATOR_PROFILES } from './generators.js';
import { checkContract, validateContract, needsTypes, densityResolver } from './contracts.js';
import { compileProject, playtest } from './devrun-project.js';
import { recordIngame, PROFILES, validateDump, loadDumpIcons } from './ingame.js';
import { renderIngame } from './ingame-render.js';
import { encodePng, encodeApng } from './png.js';
import { diffIcons } from './icon-diff.js';
import { planLevels, planStoreys, resolveStoreyProfile, STOREY_PROFILES } from './storeys.js';
import { checkRoomSet, ROOM_PROFILE_NAMES } from './rooms.js';
import { generateRoomSet, RoomGenError } from './room-gen.js';
import { generateHousePlan } from './house-plan.js';
import { PROFILE_SORT_FIELDS, renderProfileHtml } from './profile.js';
import { loadProfileReport, writeProfileHtml } from './profile-project.js';
import { writeFile, lstat, readFile } from 'node:fs/promises';
const usage = `Usage: node src/cli.js <summary|cell|find|project|types|lint|icon|render|ingame|edit|resize|diff|prefab-extract|prefab-place|generators|check|compile|playtest|icon-diff|storeys|levels|rooms|room-plan|profile> --root DIR --map FILE [--dme FILE]
  cell: --x N --y N --z N
  find: --type /path [--subtypes] [--limit N] [--offset N]
  project: --dme FILE (no --map needed)
  types: --dme FILE (--byond BIN | --tree FILE) [--type /path]   native type tree via DreamMaker -o
  lint: --map FILE --dme FILE (--byond BIN | --tree FILE)   unknown types and undefined vars; exit 3 on problems
  icon: --dmi FILE   DMI size, states, dirs, frames and delays (no --map needed)
  render: --map FILE --dme FILE (--byond BIN | --tree FILE) --out FILE.png [--z N] [--x1 N --y1 N --x2 N --y2 N]
          [--grid N] [--areas] [--show-invisible] [--icon-size N] [--joins auto|civ13|none] [--heights hills|map|off] [--heights-file FILE] [--force]
          static preview from authored source + type defaults (not a client screenshot); at most 128x128 tiles
          --joins: read-only neighbour joins (floor edges, channel junctions); auto picks them from the type tree
          --heights: terrain heights the map's metadata names (Civ13 hills): hills = the game's slope shading
            (default), map = a coloured height map with a contour per level, off; --heights-file uses another file
  ingame: --dme FILE --byond BIN --out FILE.png --x1 N --y1 N --x2 N --y2 N --z N [--profile default|civ13]
          [--map FILE] [--time-of-day NAME] [--data PATH[,PATH...]] [--save-dump FILE.json] [--force]   or: --dump FILE.json[,FILE2.json...] --out FILE.png [--interval-ms N]
          (a dump's icons are inline base64 or project-relative source paths read from --root, so a
          live game's dump, such as Civ13's character_view, renders the same way; several dumps make an
          animated PNG, one frame each; screen objects in a dump are drawn; undrawn lists clickable atoms
          that put no pixel on the map)
          boots the game headless in a temp folder (RUNS GAME CODE: -safe, 127.0.0.1, no saves) and renders the
          initialized world: runtime icons, overlays, colour matrices, planes and lighting; only config/ and
          --data paths (project-relative) are copied into that folder for the game to read
  edit: --map FILE --patch FILE.json [--apply] [--inverse-out FILE.json] [--contract FILE.json [--dme FILE (--byond BIN | --tree FILE)]]
          dry run by default; --apply replaces the map atomically after checking base sha256 and expected stacks
  resize: --map FILE [--max-x N] [--max-y N] [--max-z N] [--offset-x N] [--offset-y N] [--offset-z N] [--fill "/turf/x,/area/y"] [--base SHA256] [--apply]
          new size (unset axes keep theirs); the offset moves existing tiles; new space and holes get the fill stack;
          dry run by default; --apply rewrites the grid atomically, keeping the dictionary
  diff: --map FILE (--before FILE | --git-ref REF | --patch FILE.json) [--limit N]
          [--out FILE.png --dme FILE (--byond BIN | --tree FILE) [--z N] [--x1 N --y1 N --x2 N --y2 N] [--pad N] [--force]]
          changed cells by atom stack (removed/added atoms); --out draws before | after | highlighted changes
  prefab-extract: --map FILE --x1 N --y1 N --x2 N --y2 N --z N --out FILE.json [--layers movable,turf,area]
  prefab-place: --map FILE --prefab FILE.json --x N --y N --z N [--mode replace|overlay] [--out PATCH.json]
          makes an edit patch (base = the map's sha256); preview it with diff --patch, apply it with edit
  generators: --map FILE --dme FILE (--byond BIN | --tree FILE) [--profile default|civ13] [--roots /a,/b] [--z N] [--limit N]
          [--out FILE.png --x1 N --y1 N --x2 N --y2 N --z N [--force]]
          spawners, loot drops and landmarks: where they are and the types their vars name; --out marks them on a render
  check: --map FILE --contract FILE.json [--dme FILE (--byond BIN | --tree FILE)]
          spatial contract: require/forbid/area counts, reachable/unreachable routes, enclosed rooms; exit 3 on failure
          (edit --contract refuses --apply when the edited map would fail it)
  storeys: --map FILE --dme FILE (--byond BIN | --tree FILE) --surface Z [--levels Z,Z...] [--below Z,Z...] [--profile civ13|ps13 | --profile-file PROFILE.json] (--out PATCH.json | --apply)
          folds the upper building levels (default: every level over --surface) into storeys of the surface, by the
          game's migration rules (loft floors, rooftops, walls, stairs, ladders, fittings, items, one roof per tile);
          writes an edit patch (never overwritten) and prints the report and the resize that drops the levels;
          preview with diff --patch, apply with edit --apply then resize --max-z; profile ps13 also folds the levels
          under the surface into rock storeys (undug rock lays nothing) and keeps only the surface (resize --offset-z);
          --apply does the edit and the resize in one atomic write
  levels: --map FILE --dme FILE (--byond BIN | --tree FILE) [--surface Z] [--fill-area PATH] [--profile civ13 | --profile-file PROFILE.json] (--out PATCH.json | --apply)
          the reverse of storeys: lifts each storey of the surface (default: the top level) onto its own new level
          over it, without its storey vars, so it can be edited level by level; storeys --surface Z folds it back and
          gives every untouched tile its stack again. New levels are open air in one outdoor area (--fill-area);
          --apply does the resize and the edit in one atomic write, --out writes the patch for after the resize
  rooms: --set FILE.json [--profile civ13 | --profile-file PROFILE.json]   (no --root needed)
          checks a planned or staged set (houses by storey, yards) against the room and setting rules: way in,
          way up, clear routes, furniture for each purpose, light, furnishing, hearths and chimneys, upgrades,
          power, water and outdoor settings; exit 3 on any break. Plan tiles: x east, y south from the top row
  room-plan: --brief FILE.json [--out SET.json] [--house-plan timber|stone]   (no --root needed)
          lays out and furnishes a house from {width, height, storeys: [purpose, ...], door, seed, upgrades}
          and checks it with the rooms rules; the same brief and seed give the same set. Exit 3 when no layout passes
  icon-diff: --before FILE.dmi|none --after FILE.dmi|none [--out FILE.png] [--threshold N] [--force]   (no --root needed)
          state-by-state DMI comparison: added, removed and changed states (size, dirs, frames, delays,
          pixels); --out draws one row per changed state: before | after | heatmap
  compile: --dme FILE --byond BIN [--map FILE]   full DreamMaker build in a temp folder; structured errors/warnings, exit 3 on errors
  playtest: --dme FILE --byond BIN [--map FILE] [--port N] [--minutes N] [--profile-procs] [--follow]
          RUNS THE GAME for you to join with Dream Seeker: temp folder, -safe, 127.0.0.1 only, no saves.
          Stops after --minutes (default 30) or Ctrl+C; reports runtime errors with source lines and the proc profile
  profile: --in FILE.json [--before BASE.json] [--sendmaps FILE.json] [--top N] [--sort total|self|calls|us_per_call|overtime] [--group] [--html OUT.html] [--force] [--root DIR]
          analyzes BYOND world.Profile proc and sendmaps JSON dumps, computes regressions/improvements against --before,
          groups by owner type (--group), and optionally writes a self-contained HTML report (--html; never overwrites without --force)
Apart from ingame and playtest, nothing runs DM code or touches a server. Only render/diff/prefab/generators/storeys/levels/room-plan --out, profile --html, edit --apply, resize --apply, storeys/levels --apply and edit --inverse-out write files.`;
function options(args) {
  const opts = Object.create(null), allowed = new Set(['root','map','dme','x','y','z','type','subtypes','limit','offset','byond','tree','dmi','out','x1','y1','x2','y2','grid','areas','show-invisible','icon-size','force','patch','apply','inverse-out','profile','time-of-day','save-dump','dump','before','git-ref','pad','layers','prefab','mode','roots','contract','port','minutes','profile-procs','follow','after','threshold','interval-ms','max-x','max-y','max-z','offset-x','offset-y','offset-z','fill','base','data','joins','heights','heights-file','surface','levels','below','profile-file','set','brief','house-plan','in','sendmaps','top','sort','group','html']);
  for (let i=0;i<args.length;i++) {
    const flag=args[i]; if (!flag.startsWith('--') || !allowed.has(flag.slice(2))) throw new Error(`Unknown option ${flag}`);
    const key=flag.slice(2); if (key in opts) throw new Error(`Duplicate option --${key}`);
    if(['subtypes','areas','show-invisible','force','apply','profile-procs','follow','group'].includes(key)) opts[key]=true;
    else { if(i+1>=args.length || args[i+1].startsWith('--')) throw new Error(`Missing value for ${flag}`); opts[key]=args[++i]; }
  }
  return opts;
}
function integer(value, name, fallback) {
  if(value===undefined && fallback!==undefined) return fallback;
  if(typeof value!=='string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(`Invalid --${name}`);
  return Number(value);
}
async function contractChecker(opts, dme) {
  const contract=validateContract(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readFile(opts.contract))));
  let density=null;
  if(needsTypes(contract)) {
    if(!dme) throw new Error('This contract has an actor with dense: true; pass --dme with --byond or --tree');
    const renderer=await loadRenderer({root:opts.root,dme:opts.dme,binDir:opts.byond,treeFile:opts.tree});
    density=densityResolver(renderer.tree,renderer.project.sourceLine,renderer.defines);
  }
  return text => { const r=checkContract(parseDmm(text),contract,{isDense:density?.isDense}); if(density) r.unresolvedDensity=[...density.unresolved].sort().slice(0,50); return r; };
}
try {
  const [command,...args]=process.argv.slice(2);
  if(!command || command==='--help') { console.log(usage); process.exit(0); }
  if(!['summary','cell','find','project','types','lint','icon','render','ingame','edit','diff','prefab-extract','prefab-place','generators','check','compile','playtest','icon-diff','resize','storeys','levels','rooms','room-plan','profile'].includes(command)) throw new Error('Unknown command');
  const opts=options(args);
  if(command==='rooms') {
    if(!opts.set) throw new Error('--set is required');
    if(opts.profile!==undefined && opts['profile-file']!==undefined) throw new Error('Use --profile or --profile-file, not both');
    if(opts.profile!==undefined && !ROOM_PROFILE_NAMES.includes(opts.profile)) throw new Error(`Unknown --profile (known: ${ROOM_PROFILE_NAMES.join(', ')})`);
    const json=async f=>{ const b=await readFile(f); if(b.length>16*1024*1024) throw new Error(`${f}: larger than 16 MiB`); return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b).replace(/^\uFEFF/,'')); };
    const profile=opts['profile-file']!==undefined?await json(opts['profile-file']):opts.profile;
    const report=checkRoomSet(await json(opts.set),profile);
    console.log(boundedJson({schemaVersion:1,provenance:{set:opts.set,profile:report.profile,truthLayer:'planned-set'},data:{...report,
      limitations:['Checks the set as described: it does not read a map or run game code, and film-only rules (sight lines, animation, held items, actor motion) are not checked.']}}));
    process.exit(report.passed?0:3);
  }
  if(command==='room-plan') {
    if(!opts.brief) throw new Error('--brief is required');
    const b=await readFile(opts.brief); if(b.length>64*1024) throw new Error(`${opts.brief}: larger than 64 KiB`);
    const brief=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b).replace(/^\uFEFF/,''));
    let plan;
    const material=opts['house-plan']; if(material!==undefined && !['timber','stone'].includes(material)) throw new Error('--house-plan is timber or stone');
    try { plan=material?generateHousePlan(brief,{material}):generateRoomSet(brief); }
    catch(e) { if(!(e instanceof RoomGenError) || !e.problems.length) throw e; console.log(boundedJson({schemaVersion:1,data:{passed:false,message:e.message,problems:e.problems}})); process.exit(3); }
    if(opts.out) await writeFile(opts.out,JSON.stringify(plan.set)+'\n',{flag:'wx'});
    console.log(boundedJson({schemaVersion:1,provenance:{brief:opts.brief,profile:'civ13',truthLayer:'planned-set'},data:{passed:true,seed:plan.seed,...(material?{housePlan:{code:plan.code,storeys:plan.storeys,tiles:plan.tiles,supports:plan.supports}}:{attempt:plan.attempt,upgrades:plan.upgrades}),...(opts.out?{out:opts.out}:{set:plan.set}),
      limitations:['A plan only: nothing is placed in a map or a game, and no game code runs.']}}));
    process.exit(0);
  }
  if(command==='icon-diff') {
    if(!opts.before || !opts.after) throw new Error('--before and --after are required (a .dmi path or none)');
    const load=async f=>{ if(f==='none') return null; try { return decodeDmi(await readFile(f),{plainPng:true}); } catch(e) { throw new Error(`${f}: ${e.message}`); } };
    const before=await load(opts.before), after=await load(opts.after);
    if(!before && !after) throw new Error('--before and --after cannot both be none');
    const threshold=integer(opts.threshold,'threshold',0); if(threshold>255) throw new Error('Invalid --threshold');
    const d=diffIcons(before,after,{threshold});
    let out=null;
    if(opts.out && d.image) {
      if(!/\.png$/i.test(opts.out)) throw new Error('--out must name a .png file');
      await writeFile(opts.out,encodePng(d.image,{text:{Comment:'byond-devtools icon-diff: before | after | heatmap'}}),{flag:opts.force?'w':'wx'}); out=opts.out;
    }
    console.log(boundedJson({schemaVersion:1,data:{...d.summary,out,states:d.states.filter(x=>x.change!=='same')}}));
    process.exit(d.summary.added+d.summary.removed+d.summary.changed ? 3 : 0);
  }
  if(command==='profile') {
    if(!opts.in) throw new Error('--in is required');
    const top=integer(opts.top,'top',25);
    if(top<1 || top>200000) throw new Error('Invalid --top');
    const sortBy=opts.sort??'total';
    if(!PROFILE_SORT_FIELDS.includes(sortBy)) throw new Error(`--sort must be one of ${PROFILE_SORT_FIELDS.join(', ')}`);
    const report=await loadProfileReport({file:opts.in,beforeFile:opts.before??null,sendmapsFile:opts.sendmaps??null,root:opts.root??null,top,sortBy,groupByType:!!opts.group});
    if(opts.html) {
      const html=renderProfileHtml(report,{title:`BYOND Profile: ${opts.in}`});
      await writeProfileHtml(opts.html,html,{force:!!opts.force});
    }
    console.log(boundedJson({schemaVersion:1,provenance:{...report.provenance,root:opts.root??null,truthLayer:'byond-profile'},data:{...report.analysis,diff:report.diff,html:opts.html??null}}));
    process.exit(0);
  }
  if(!opts.root) throw new Error('--root is required');
  const dme=opts.dme ? await readProjectFile(opts.root,opts.dme,16*1024*1024) : null;
  let result;
  if(command==='render') {
    if(!dme) throw new Error('--dme is required'); if(!opts.map) throw new Error('--map is required');
    if(!opts.out || !/\.png$/i.test(opts.out)) throw new Error('--out must name a .png file');
    let exists=false; try { exists=!!(await lstat(opts.out)); } catch {}
    if(exists && !opts.force) throw new Error(`${opts.out} exists; pass --force to overwrite`);
    const region={z:integer(opts.z,'z',1),grid:integer(opts.grid,'grid',0),areas:!!opts.areas,showInvisible:!!opts['show-invisible']};
    for(const k of ['x1','y1','x2','y2']) if(opts[k]!==undefined) region[k]=integer(opts[k],k);
    if(opts['icon-size']!==undefined) { region.iconSize=integer(opts['icon-size'],'icon-size'); if(region.iconSize<1||region.iconSize>256) throw new Error('Invalid --icon-size'); }
    const joins=opts.joins??'auto'; if(!JOIN_PROFILE_NAMES.includes(joins)) throw new Error(`--joins must be one of ${JOIN_PROFILE_NAMES.join(', ')}`);
    const renderer=await loadRenderer({root:opts.root,dme:opts.dme,binDir:opts.byond,treeFile:opts.tree,joins});
    const heights=opts.heights??'hills'; if(!HEIGHT_MODES.includes(heights)) throw new Error(`--heights must be one of ${HEIGHT_MODES.join(', ')}`);
    const {png,result:r,provenance}=await renderMap(renderer,{root:opts.root,map:opts.map,...region,heights,heightsFile:opts['heights-file']??null});
    await writeFile(opts.out,png,{flag:opts.force?'w':'wx'});
    result=({schemaVersion:1,provenance:{...provenance,compilerErrors:renderer.project.compiler?.errorCount??null},data:{out:opts.out,width:r.width,height:r.height,drawn:r.drawn,holes:r.holes,diagnostics:r.diagnostics,
      notModelled:['New()/Initialize() changes','runtime overlays and smoothing beyond the preview joins in provenance.joins and the hill shading in provenance.heights','lighting','animation past frame 1','filters and transforms','colour matrices','see_invisible']}});
  }
  else if(command==='ingame') {
    if(!opts.out || !/\.png$/i.test(opts.out)) throw new Error('--out must name a .png file');
    const exists=async f=>{ try { return !!(await lstat(f)); } catch { return false; } };
    if(await exists(opts.out) && !opts.force) throw new Error(`${opts.out} exists; pass --force to overwrite`);
    if(opts['save-dump'] && await exists(opts['save-dump'])) throw new Error(`${opts['save-dump']} exists`);
    let dump, run=null, more=[];
    if(opts.dump) {
      // Several dumps (comma-separated, e.g. character_view snapshots over time) make an animated PNG.
      const files=String(opts.dump).split(',').filter(Boolean); if(files.length>60) throw new Error('At most 60 dumps');
      [dump,...more]=await Promise.all(files.map(async f=>JSON.parse(await readFile(f,'utf8'))));
    }
    else {
      if(!dme) throw new Error('--dme is required'); if(!opts.byond) throw new Error('--byond is required');
      const profile=opts.profile??'default'; if(!PROFILES.includes(profile)) throw new Error(`--profile must be one of ${PROFILES.join(', ')}`);
      const region={}; for(const k of ['x1','y1','x2','y2','z']) region[k]=integer(opts[k],k);
      run=await recordIngame({root:opts.root,dme:opts.dme,map:opts.map,binDir:opts.byond,profile,region,timeOfDay:opts['time-of-day'],dataPaths:opts.data?String(opts.data).split(',').filter(Boolean):[],onPhase:p=>console.error(JSON.stringify({phase:p}))});
      if(run.status!=='ok') { const e=new Error(`in-game run ${run.status}: ${run.failure??''}`); e.details=run; console.error(JSON.stringify({compiler:run.compiler,runtime:run.runtime?.slice(-4000)})); throw e; }
      dump=run.dump;
      if(opts['save-dump']) await writeFile(opts['save-dump'],JSON.stringify(dump)+'\n',{flag:'wx'});
    }
    validateDump(dump,{maxTiles:128*128}); for(const d of more) validateDump(d,{maxTiles:128*128});
    const r=renderIngame(dump,await loadDumpIcons(dump,opts.root));
    const comment=`byond-devtools in-game render; ${r.truthLayer}; composed by byond-devtools, not a client screenshot`;
    let animation=null;
    if(more.length) {
      const frames=[r]; for(const d of more) frames.push(renderIngame(d,await loadDumpIcons(d,opts.root)));
      const interval=integer(opts['interval-ms'],'interval-ms',1000);
      const width=Math.max(...frames.map(f=>f.width)), height=Math.max(...frames.map(f=>f.height));
      const fit=f=>{ if(f.width===width&&f.height===height) return f.rgba; const out=new Uint8Array(width*height*4); for(let y=0;y<f.height;y++) out.set(f.rgba.subarray(y*f.width*4,(y+1)*f.width*4),y*width*4); return out; };
      await writeFile(opts.out,encodeApng(frames.map(fit),{width,height,delaysMs:frames.map(()=>interval),text:{Comment:comment}}),{flag:opts.force?'w':'wx'});
      animation={frames:frames.length,intervalMs:interval,width,height,undrawnPerFrame:frames.map(f=>f.undrawnCount)};
    } else await writeFile(opts.out,encodePng(r,{text:{Comment:comment}}),{flag:opts.force?'w':'wx'});
    result={schemaVersion:1,provenance:{...dump.provenance,byond:dump.byond,region:dump.region,timeOfDay:dump.time_of_day,seconds:run?.seconds??null,runtimeErrors:run?.runtimeErrors??null},
      data:{out:opts.out,width:r.width,height:r.height,drawn:r.drawn,diagnostics:r.diagnostics,undrawn:r.undrawn,undrawnCount:r.undrawnCount,animation,
        notModelled:['filters (incl. client ambient occlusion)','maptext','vis_contents on movables','animation past frame 1','KEEP_TOGETHER groups','client.color and secondary-map screen objects']}};
  }
  else if(command==='edit') {
    if(!opts.map) throw new Error('--map is required'); if(!opts.patch) throw new Error('--patch is required');
    const patchBytes=await readFile(opts.patch); if(patchBytes.byteLength>16*1024*1024) throw new Error('Patch byte limit exceeded');
    const patch=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(patchBytes));
    if(opts['inverse-out']) { let exists=false; try { exists=!!(await lstat(opts['inverse-out'])); } catch {} if(exists) throw new Error(`${opts['inverse-out']} exists`); }
    const postcondition=opts.contract?await contractChecker(opts,dme):undefined;
    const report=await editMapFile({root:opts.root,map:opts.map,patch,apply:!!opts.apply,postcondition});
    if(report.postcondition?.failed) process.exitCode=3;
    if(opts['inverse-out']) await writeFile(opts['inverse-out'],JSON.stringify(report.inverse,null,1)+'\n',{flag:'wx'});
    result={schemaVersion:1,provenance:{map:report.map,baseSha256:report.baseSha256,truthLayer:'authored-source'},data:{...report,inverse:opts['inverse-out']?{file:opts['inverse-out']}:report.inverse}};
  }
  else if(command==='resize') {
    if(!opts.map) throw new Error('--map is required');
    const spec={};
    for(const [flag,k] of [['max-x','maxX'],['max-y','maxY'],['max-z','maxZ']]) if(opts[flag]!==undefined) spec[k]=integer(opts[flag],flag,1);
    for(const [flag,k] of [['offset-x','offsetX'],['offset-y','offsetY'],['offset-z','offsetZ']]) if(opts[flag]!==undefined) { if(!/^-?\d+$/.test(opts[flag])) throw new Error(`Invalid --${flag}`); spec[k]=Number(opts[flag]); }
    if(opts.fill!==undefined) spec.fill=parseDmm(`"a" = (${opts.fill})\n(1,1,1) = {"\na\n"}\n`).definitions[0].atoms.map(a=>a.raw.trim());
    if(opts.base!==undefined) spec.base=opts.base;
    const report=await resizeMapFile({root:opts.root,map:opts.map,spec,apply:!!opts.apply});
    result={schemaVersion:1,provenance:{map:report.map,baseSha256:report.baseSha256,truthLayer:'authored-source'},data:report};
  }
  else if(command==='diff') {
    if(!opts.map) throw new Error('--map is required');
    let patch;
    if(opts.patch) { const bytes=await readFile(opts.patch); if(bytes.byteLength>16*1024*1024) throw new Error('Patch byte limit exceeded'); patch=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)); }
    if(opts.out) {
      if(!/\.png$/i.test(opts.out)) throw new Error('--out must name a .png file');
      if(!dme) throw new Error('--dme is required with --out');
      let exists=false; try { exists=!!(await lstat(opts.out)); } catch {}
      if(exists && !opts.force) throw new Error(`${opts.out} exists; pass --force to overwrite`);
    }
    const loaded=await loadDiff({root:opts.root,map:opts.map,before:opts.before,gitRef:opts['git-ref'],patch,limit:integer(opts.limit,'limit',10000)});
    let image=null;
    if(opts.out) {
      let region;
      if(['x1','y1','x2','y2'].some(k=>opts[k]!==undefined)) { region={z:integer(opts.z,'z',1)}; for(const k of ['x1','y1','x2','y2']) region[k]=integer(opts[k],k); }
      const renderer=await loadRenderer({root:opts.root,dme:opts.dme,binDir:opts.byond,treeFile:opts.tree});
      const pad=integer(opts.pad,'pad',2);
      region??=diffRegion(loaded.diff,{z:opts.z!==undefined?integer(opts.z,'z'):undefined,pad});
      const r=region?await renderDiff(renderer,{root:opts.root,loaded,region}):null;
      if(r) { await writeFile(opts.out,r.png,{flag:opts.force?'w':'wx'}); image={out:opts.out,width:r.width,height:r.height,region:r.region,outlined:r.outlined,panels:['before','after','highlight'],diagnostics:r.diagnostics}; }
      else image={out:null,reason:'no changed cells on the requested level'};
    }
    result={schemaVersion:1,provenance:{before:loaded.before,after:loaded.after,truthLayer:'authored-source'},data:{...loaded.diff,image}};
  }
  else if(command==='prefab-extract' || command==='prefab-place') {
    if(!opts.map) throw new Error('--map is required');
    if(opts.out) { if(!/\.json$/i.test(opts.out)) throw new Error('--out must name a .json file'); let exists=false; try { exists=!!(await lstat(opts.out)); } catch {} if(exists) throw new Error(`${opts.out} exists`); }
    const input=await readProjectFile(opts.root,opts.map), map=parseDmm(input.text.replace(/^\uFEFF/,''));
    const provenance={map:opts.map,sha256:input.sha256,truthLayer:'authored-source'};
    let out;
    if(command==='prefab-extract') {
      if(!opts.out) throw new Error('--out is required');
      const region={}; for(const k of ['x1','y1','x2','y2','z']) region[k]=integer(opts[k],k);
      out=extractPrefab(map,{...region,layers:opts.layers?opts.layers.split(','):undefined,source:{map:opts.map,sha256:input.sha256}});
      result={schemaVersion:1,provenance,data:{out:opts.out,width:out.width,height:out.height,cells:out.cells.length,holes:out.holes,types:out.types.length}};
    } else {
      if(!opts.prefab) throw new Error('--prefab is required');
      const prefab=validatePrefab(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readFile(opts.prefab))));
      out=placePrefab(map,prefab,{x:integer(opts.x,'x'),y:integer(opts.y,'y'),z:integer(opts.z,'z'),mode:opts.mode??'replace',base:input.sha256});
      result={schemaVersion:1,provenance,data:opts.out?{out:opts.out,edits:out.edits.length,...out.prefab}:out};
    }
    if(opts.out) await writeFile(opts.out,JSON.stringify(out,null,1)+'\n',{flag:'wx'});
  }
  else if(command==='generators') {
    if(!opts.map) throw new Error('--map is required'); if(!dme) throw new Error('--dme is required');
    const profile=opts.profile??'default'; if(!GENERATOR_PROFILES[profile]) throw new Error(`--profile must be one of ${Object.keys(GENERATOR_PROFILES).join(', ')}`);
    const roots=opts.roots?opts.roots.split(','):GENERATOR_PROFILES[profile].roots;
    let region=null;
    if(opts.out) {
      if(!/\.png$/i.test(opts.out)) throw new Error('--out must name a .png file');
      let exists=false; try { exists=!!(await lstat(opts.out)); } catch {}
      if(exists && !opts.force) throw new Error(`${opts.out} exists; pass --force to overwrite`);
      region={}; for(const k of ['x1','y1','x2','y2','z']) region[k]=integer(opts[k],k);
    }
    const renderer=await loadRenderer({root:opts.root,dme:opts.dme,binDir:opts.byond,treeFile:opts.tree});
    const input=await readProjectFile(opts.root,opts.map), map=parseDmm(input.text.replace(/^\uFEFF/,''));
    const found=findGenerators(map,renderer.tree,renderer.project.sourceLine,{roots,z:opts.z!==undefined?integer(opts.z,'z'):undefined,limit:integer(opts.limit,'limit',10000),defines:renderer.defines});
    let image=null;
    if(region) {
      const r=await renderMap(renderer,{root:opts.root,mapText:map.source,...region,showInvisible:true});
      const inRegion=[]; for(let y=region.y1;y<=region.y2;y++) for(let x=region.x1;x<=region.x2;x++) { const c=map.inspectCell(x,y,region.z); if(c && c.atoms.some(a=>renderer.tree.has(a.path) && roots.some(rt=>renderer.tree.isA(a.path,rt)))) inRegion.push({x,y,z:region.z}); }
      const marked=markTiles(r.result,inRegion,region,renderer.iconSize);
      await writeFile(opts.out,encodePng(r.result,{text:{Comment:'byond-devtools generator map: static render with invisible atoms shown, generator tiles outlined'}}),{flag:opts.force?'w':'wx'});
      image={out:opts.out,width:r.result.width,height:r.result.height,region,marked,diagnostics:r.result.diagnostics};
    }
    result={schemaVersion:1,provenance:{map:opts.map,sha256:input.sha256,dme:renderer.project.dme,truthLayer:'authored-source+native-type-tree',profile},data:{...found,image,
      limitations:['Spawn targets are read from var source text, not by running the generator; whether its code uses that var is not proven.','Generators made at runtime by other code (events, map metadata, ecology) are not listed.']}};
  }
  else if(command==='storeys' || command==='levels') {
    if(!opts.map) throw new Error('--map is required'); if(!dme) throw new Error('--dme is required');
    if(!opts.apply && !opts.out) throw new Error('--out is required unless --apply');
    if(opts.out!==undefined) {
      if(!/\.json$/i.test(opts.out)) throw new Error('--out must name a .json file');
      let exists=false; try { exists=!!(await lstat(opts.out)); } catch {} if(exists) throw new Error(`${opts.out} exists`);
    }
    if(opts.profile!==undefined&&opts['profile-file']!==undefined) throw new Error('Use --profile or --profile-file, not both');
    let profile=opts.profile??'civ13';
    if(opts['profile-file']!==undefined) { const file=await readProjectFile(opts.root,opts['profile-file']); try { profile=resolveStoreyProfile(JSON.parse(file.text.replace(/^\uFEFF/,''))); } catch(e) { throw new Error(`--profile-file ${opts['profile-file']}: ${e.message}`); } }
    else if(!STOREY_PROFILES[profile]) throw new Error(`--profile must be one of ${Object.keys(STOREY_PROFILES).join(', ')}`);
    const surface=opts.surface!==undefined||command==='storeys'?integer(opts.surface,'surface'):undefined;
    const renderer=await loadRenderer({root:opts.root,dme:opts.dme,binDir:opts.byond,treeFile:opts.tree});
    const {tree,defines}=renderer, sourceLine=renderer.project.sourceLine, unresolved=new Set();
    const define=name=>{ const body=defines.get(name); return typeof body==='string'?body.trim().replace(/^\((.*)\)$/,'$1'):null; };
    const value=(p,name)=>{
      if(!tree.has(p)) { unresolved.add(`${p} (unknown type)`); return null; }
      const r=resolveVar(tree.lookupVar(p,name),sourceLine,defines);
      if(r.status==='literal') return r.raw;
      if(r.status==='define') return define(r.raw);
      if(r.status==='folded') return String(r.value);
      if(r.status!=='unset') unresolved.add(`${p}.${name}`);
      return null;
    };
    const isA=(p,b)=>{ if(!tree.has(p)) { unresolved.add(`${p} (unknown type)`); return false; } return tree.isA(p,b); };
    const input=await readProjectFile(opts.root,opts.map), map=parseDmm(input.text.replace(/^\uFEFF/,''));
    const profileOut=opts['profile-file']?{file:opts['profile-file'],extends:profile.extends}:profile;
    const facts={isA,value,define};
    let plan, steps, next, limitations;
    if(command==='storeys') {
      const levels=opts.levels!==undefined?String(opts.levels).split(',').map(v=>integer(v.trim(),'levels')):undefined;
      const below=opts.below!==undefined?String(opts.below).split(',').map(v=>integer(v.trim(),'below')):undefined;
      plan=planStoreys(map,{surface,levels,below,profile,facts,base:input.sha256});
      steps=[{edit:plan.patch},{resize:plan.resize}];
      next=[`diff --map ${opts.map} --patch ${opts.out??'PATCH.json'}`,`edit --map ${opts.map} --patch ${opts.out??'PATCH.json'} --apply`,`resize --map ${opts.map} --max-z ${plan.resize.maxZ}${plan.resize.offsetZ?` --offset-z ${plan.resize.offsetZ}`:''} --apply`];
      limitations=['Vars are read from type defaults and authored overrides; New()/Initialize() changes are not seen.','People, animals and anything listed in leftBehind stay on the upper levels and go with them when the levels are dropped.','Stairs keep their facing; stairsToNothing lists flights whose top has no floor.'];
    } else {
      if(opts['fill-area']!==undefined && !/^\/area(\/[A-Za-z0-9_]+)*$/.test(opts['fill-area'])) throw new Error('--fill-area must be an area type path');
      plan=planLevels(map,{surface,profile,facts,fillArea:opts['fill-area']});
      // The patch edits the resized map: its base is the map as the resize leaves it.
      const resized=await stepMapFile({root:opts.root,map:opts.map,steps:[{resize:plan.resize}]});
      plan.patch={base:resized.newSha256,...plan.patch};
      steps=[{resize:plan.resize},{edit:plan.patch}];
      next=[`resize --map ${opts.map} --max-z ${plan.resize.maxZ} --fill "${plan.resize.fill.join(',')}" --apply`,`edit --map ${opts.map} --patch ${opts.out??'PATCH.json'} --apply`,`then, to fold the levels back: storeys --map ${opts.map} --surface ${plan.report.surface} --apply`];
      limitations=['Vars are read from type defaults and authored overrides; New()/Initialize() changes are not seen.','The lifted levels are for editing: fold them back with storeys before committing the map.','Anything listed in kept stays on the surface; folding back leaves it as it is.'];
    }
    if(opts.out!==undefined) await writeFile(opts.out,JSON.stringify(plan.patch,null,1)+'\n',{flag:'wx'});
    const applied=opts.apply?await stepMapFile({root:opts.root,map:opts.map,steps,apply:true}):null;
    result={schemaVersion:1,provenance:{map:opts.map,sha256:input.sha256,dme:renderer.project.dme,truthLayer:'authored-source+native-type-tree',profile:profileOut},data:{out:opts.out??null,resize:plan.resize,...plan.report,
      applied:applied?{newSha256:applied.newSha256,steps:applied.steps.map(({kind,changes,after})=>({kind,...(changes!==undefined?{changes}:{}),...(after?{after}:{})}))}:null,
      unresolved:[...unresolved].sort().slice(0,100),unresolvedCount:unresolved.size,
      next:applied?(command==='levels'?[`edit the levels, then: storeys --map ${opts.map} --surface ${plan.report.surface} --apply`]:[]):next,
      limitations}};
  }
  else if(command==='check') {
    if(!opts.map) throw new Error('--map is required'); if(!opts.contract) throw new Error('--contract is required');
    const check=await contractChecker(opts,dme);
    const input=await readProjectFile(opts.root,opts.map);
    const report=check(input.text.replace(/^\uFEFF/,''));
    result={schemaVersion:1,provenance:{map:opts.map,sha256:input.sha256,contract:opts.contract,truthLayer:'authored-source'},data:{...report,
      limitations:['Movement is a static walk over authored tiles: Bump(), CanPass(), door locks, runtime spawns and z transitions are not modelled.']}};
    if(report.failed) process.exitCode=3;
  }
  else if(command==='compile') {
    if(!dme) throw new Error('--dme is required'); if(!opts.byond) throw new Error('--byond is required');
    const r=await compileProject({root:opts.root,dme:opts.dme,map:opts.map,binDir:opts.byond});
    result={schemaVersion:1,provenance:{dme:opts.dme,dmeSha256:r.dmeSha256,map:r.map,truthLayer:'native-compiler'},data:r};
    if(r.status!=='ok') process.exitCode=3;
  }
  else if(command==='playtest') {
    if(!dme) throw new Error('--dme is required'); if(!opts.byond) throw new Error('--byond is required');
    const minutes=opts.minutes!==undefined?Number(opts.minutes):30; if(!(minutes>0 && minutes<=1440)) throw new Error('Invalid --minutes');
    const port=opts.port!==undefined?integer(opts.port,'port'):undefined; if(port!==undefined && (port<1024||port>65535)) throw new Error('--port must be 1024-65535');
    const ac=new AbortController(); const stop=()=>ac.abort(); process.once('SIGINT',stop); process.once('SIGTERM',stop);
    console.error(JSON.stringify({phase:'compile'}));
    const r=await playtest({root:opts.root,dme:opts.dme,map:opts.map,binDir:opts.byond,port,minutes,profileProcs:!!opts['profile-procs'],signal:ac.signal,
      onReady:({url})=>console.error(JSON.stringify({phase:'ready',url,join:`Open ${url} in Dream Seeker (or run: DreamSeeker ${url}); Ctrl+C stops the world`})),
      onLog:opts.follow?chunk=>process.stderr.write(chunk):undefined});
    process.off('SIGINT',stop); process.off('SIGTERM',stop);
    result={schemaVersion:1,provenance:{dme:opts.dme,dmeSha256:r.compile.dmeSha256,map:opts.map??null,truthLayer:'native-playtest'},data:r};
    if(r.status==='compile-failed'||r.status==='boot-failed') process.exitCode=3;
  }
  else if(command==='icon') {
    if(!opts.dmi) throw new Error('--dmi is required');
    const input=await readProjectBytes(opts.root,opts.dmi), icon=decodeDmi(input.data);
    result={schemaVersion:1,provenance:{dmi:opts.dmi,sha256:input.sha256,bytes:input.bytes,truthLayer:'authored-asset'},data:{version:icon.version,width:icon.width,height:icon.height,sheet:icon.sheet,
      png:{colorType:icon.colorType,bitDepth:icon.bitDepth},states:icon.states.map(s=>({name:s.name,dirs:s.dirs,frames:s.frames,delay:s.delay,movement:s.movement,loop:s.loop,rewind:s.rewind}))}};
  }
  else if(command==='types' || command==='lint') {
    if(!dme) throw new Error('--dme is required');
    const project=await loadProjectTypes({root:opts.root,dme:opts.dme,binDir:opts.byond,treeFile:opts.tree});
    const tree=parseTypeTree(project.xml), defines=collectDefines(project.defineSources);
    await project.preload([...new Set([...project.xml.matchAll(/file="([^":]+):\d+"/g)].map(m=>m[1]))]);
    const provenance={dme:project.dme,truthLayer:'native-type-tree',source:opts.tree?'saved-tree':'DreamMaker -o',recoveredTags:tree.recoveredTags,compilerExit:project.compiler?.status??null,compilerErrors:project.compiler?.errorCount??null,firstCompilerErrors:project.compiler?.errors?.slice(0,5)??[]};
    if(command==='types') {
      const RENDER=['icon','icon_state','layer','plane','dir','pixel_x','pixel_y','color','alpha','density','opacity'];
      if(opts.type) {
        if(!tree.has(opts.type)) throw new Error(`Unknown type ${opts.type}`);
        const chain=tree.chain(opts.type), names=new Set(); for(const p of chain) for(const v of tree.get(p)?.vars||[]) names.add(v);
        const vars={}; for(const n of [...names].sort()) { const e=tree.lookupVar(opts.type,n); vars[n]={...resolveVar(e,project.sourceLine,defines),declaredIn:e.from,at:e.file?`${e.file}:${e.line}`:null}; }
        result={schemaVersion:1,provenance,data:{type:opts.type,chain,file:tree.get(opts.type)?.file??null,vars}};
      } else {
        const coverage={}; let atoms=0;
        for(const p of tree.paths()) { if(!tree.isA(p,'/atom')) continue; atoms++; for(const v of RENDER) { const st=resolveVar(tree.lookupVar(p,v),project.sourceLine,defines).status; (coverage[v]??={})[st]=(coverage[v][st]||0)+1; } }
        result={schemaVersion:1,provenance,data:{types:tree.size,atomTypes:atoms,defines:defines.size,renderVarResolution:coverage,
          limitations:['Values are trusted only when the declaring line holds a literal, a macro for one, or simple + - * / arithmetic over those.','Conditional #define branches are not evaluated; a macro defined twice differently is unresolved.']}};
      }
    } else {
      if(!opts.map) throw new Error('--map is required');
      const input=await readProjectFile(opts.root,opts.map), map=parseDmm(input.text);
      const lint=lintMap(map,tree,{overrideKeys:raw=>overrideAssignments(raw).map(o=>o.key)});
      result={schemaVersion:1,provenance:{...provenance,map:opts.map,sha256:input.sha256},data:{...lint,parserDiagnostics:map.diagnostics}};
      if(lint.problems.length || map.diagnostics.length) process.exitCode=3;
    }
  }
  else if(command==='project') { if(!dme) throw new Error('--dme is required'); result={...inspectDme(dme.text),file:opts.dme,sha256:dme.sha256}; }
  else {
    if(!opts.map) throw new Error('--map is required');
    const input=await readProjectFile(opts.root,opts.map), map=parseDmm(input.text);
    const provenance={map:opts.map,sha256:input.sha256,bytes:input.bytes,truthLayer:'authored-source',dme:dme?{file:opts.dme,sha256:dme.sha256,resolution:'not-resolved'}:null};
    let data;
    if(command==='summary') data=map.summary();
    else if(command==='cell') data=map.inspectCell(integer(opts.x,'x'),integer(opts.y,'y'),integer(opts.z,'z'));
    else { if(!opts.type) throw new Error('--type is required'); data=map.find(opts.type,{includeSubtypes:!!opts.subtypes,limit:integer(opts.limit,'limit',100),offset:integer(opts.offset,'offset',0)}); }
    result={schemaVersion:1,provenance,data};
  }
  console.log(boundedJson(result));
} catch(error) { console.error(JSON.stringify({error:error.name,message:error.message,...(error.edit!==undefined?{edit:error.edit}:{}),...(error.actual?{actual:error.actual}:{}),...(error.actualSha256?{actualSha256:error.actualSha256}:{}),...(error.postcondition?{postcondition:error.postcondition}:{})})); process.exitCode=1; }
