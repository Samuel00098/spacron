const { readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');

module.exports = async ({ electronPlatformName, packager }) => {
  if (electronPlatformName !== 'win32') return;

  // Electron Builder has no hook between extracting the header icon and
  // showing SpiderBanner, so extend that part of its one-click template.
  const template = require.resolve('app-builder-lib/templates/nsis/installSection.nsh');
  const original = '    File /oname=$PLUGINSDIR\\installerHeaderico.ico "${HEADER_ICO}"';
  const whiteIcon = path.join(packager.projectDir, 'static', 'icon.ico');
  const themed = [
    '    ReadRegDWORD $0 HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize" "AppsUseLightTheme"',
    '    ${If} $0 == 0',
    '    ${AndIfNot} ${Errors}',
    `      File /oname=$PLUGINSDIR\\installerHeaderico.ico "${whiteIcon}"`,
    '    ${Else}',
    `  ${original}`,
    '    ${EndIf}',
  ].join('\n');
  const script = (await readFile(template, 'utf8')).replace(/\r\n/g, '\n');
  if (script.includes(themed)) return;
  const updated = script.replace(`${original}\n`, `${themed}\n`);
  if (updated === script) throw new Error('Electron Builder changed its installer banner template.');
  await writeFile(template, updated);
};
