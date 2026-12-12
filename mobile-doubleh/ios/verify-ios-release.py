"""Xcode's final build phase checks the actual bundled config and processed plist."""
import json
import os
from pathlib import Path
import plistlib
import sys

if os.environ.get('CONFIGURATION') != 'Release':
    sys.exit(0)

bundle = Path(os.environ['TARGET_BUILD_DIR']) / os.environ['UNLOCALIZED_RESOURCES_FOLDER_PATH']
config = json.loads((bundle / 'capacitor.config.json').read_text())
with (Path(os.environ['TARGET_BUILD_DIR']) / os.environ['INFOPLIST_PATH']).open('rb') as file:
    info = plistlib.load(file)
errors = []
if config.get('server', {}).get('url') != 'https://xianlianth.com/m':
    errors.append('打开的网址必须是 https://xianlianth.com/m')
if config.get('server', {}).get('cleartext'):
    errors.append('capacitor.config.json 开了明文 HTTP')
# Release has no ATS dictionary at all: catches local, arbitrary-load and domain exceptions.
if info.get('NSAppTransportSecurity'):
    errors.append('Info.plist 含 HTTP / ATS 例外，Release 不允许任何例外')
if any(config.get(platform, {}).get('webContentsDebuggingEnabled') for platform in ['ios', 'android']):
    errors.append('capacitor.config.json 开了网页调试口')
if str(info.get('CAPACITOR_DEBUG', '')).lower() in ['1', 'true', 'yes']:
    errors.append('Info.plist 开了 CAPACITOR_DEBUG')
# 推送环境：正式版只能是正式环境（看本次构建实际使用的能力文件）。
entitlements = os.environ.get('CODE_SIGN_ENTITLEMENTS')
if not entitlements:
    errors.append('没有配置推送能力文件 CODE_SIGN_ENTITLEMENTS')
else:
    with (Path(os.environ['PROJECT_DIR']) / entitlements).open('rb') as file:
        if plistlib.load(file).get('aps-environment') != 'production':
            errors.append('推送环境 aps-environment 必须是 production')
if errors:
    for error in errors:
        print('error: Double H 正式包配置不对：' + error, file=sys.stderr)
    sys.exit(1)
print('Double H Release gate: bundled config and Info.plist passed')
