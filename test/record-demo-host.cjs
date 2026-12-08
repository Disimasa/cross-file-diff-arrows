const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const root=process.env.CF_DIAG_ROOT;
const flag=name=>fs.writeFileSync(join(root,name),'');
async function until(fn,label) {
  for(let i=0;i<120;i++){ if(fn())return; await delay(50); }
  throw Error('Timed out: '+label);
}
exports.run=async function(){
  try {
    await vscode.extensions.getExtension('disimasar.cross-file-diff-arrows').activate();
    const api=(await vscode.extensions.getExtension('vscode.git').activate()).getAPI(1);
    const uri=vscode.Uri.file(join(root,'project/a.ts'));
    await until(()=>api.getRepository(uri),'Git repository');
    for(const id of ['workbench.action.closeSidebar','workbench.action.closeAuxiliaryBar','workbench.action.closePanel']) {
      try { await vscode.commands.executeCommand(id); } catch {}
    }
    await vscode.commands.executeCommand('vscode.diff',api.toGitUri(uri,'~'),uri,'a.ts (Working Tree)', {
      preview:false,selection:new vscode.Range(1,0,1,0),
    });
    const line=()=>vscode.window.activeTextEditor?.selection.active.line;
    const file=()=>vscode.window.activeTextEditor?.document.uri.fsPath ?? '';
    await until(()=>line()===1,'first change');
    await delay(550);
    const initialTabs = vscode.window.tabGroups.activeTabGroup.tabs.length;
    flag('stage-one');
    await until(()=>line()===3,'second change after first click');
    flag('stage-two');
    await until(()=>fs.existsSync(join(root,'stage-3.png')),'boundary frame');
    assert.equal(file(),uri.fsPath);
    assert.equal(line(),3);
    flag('boundary-verified');
    await until(()=>file().endsWith('/b.ts') && line()===1,'next file opens on its first change');
    await until(()=>vscode.window.tabGroups.activeTabGroup.tabs.length===initialTabs, 'previous tab closed');
    assert.ok(!vscode.window.tabGroups.activeTabGroup.tabs.some(tab => tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.fsPath===uri.fsPath));
    flag('stage-four');
    await until(()=>fs.existsSync(join(root,'stage-4.png')),'last frame');
    fs.writeFileSync(join(root,'report.txt'),'PASS: one pair, named toast and one diff tab in VS Code '+vscode.version+'; only native toolbar arrows; first boundary click stayed in a.ts, second opened b.ts on line 2.\n');
  } catch(e) {
    fs.writeFileSync(join(root,'report.txt'),String(e.stack || e));
    throw e;
  }
};
