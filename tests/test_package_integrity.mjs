// tests/test_package_integrity.mjs - Verify webOS IPK structure and assets
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('Package Integrity & webOS Conformance', () => {
    const rootDir = path.resolve('.');
    const srcDir = path.join(rootDir, 'src');
    const appinfoPath = path.join(srcDir, 'appinfo.json');

    test('1. appinfo.json contains mandatory webOS fields and valid format', () => {
        assert.ok(fs.existsSync(appinfoPath), 'appinfo.json must exist');
        const content = fs.readFileSync(appinfoPath, 'utf8');
        const manifest = JSON.parse(content);

        assert.equal(manifest.id, 'org.webosbrew.vkvideo.adfree', 'Manifest id mismatch');
        assert.equal(manifest.version, '1.0.0', 'Manifest version mismatch');
        assert.equal(manifest.type, 'web', 'Manifest type must be web');
        assert.equal(manifest.main, 'index.html', 'Manifest main entry mismatch');
        assert.equal(manifest.resolution, '1920x1080', 'UI resolution must be 1920x1080 for 60fps leanback');
        assert.equal(manifest.privilegedJail, true, 'privilegedJail required for webOS homebrew');
        assert.equal(manifest.allowCrossDomain, true, 'allowCrossDomain required for CORS HLS streams');
        assert.equal(manifest.disableBackHistoryAPI, true, 'disableBackHistoryAPI required for webOS back key');
    });

    test('2. All required runtime JS libraries and source files are present', () => {
        const requiredFiles = [
            'src/index.html',
            'src/css/style.css',
            'src/js/api.js',
            'src/js/player.js',
            'src/js/navigation.js',
            'src/js/hls.min.js',
            'src/js/qrcode.min.js',
            'src/assets/icon.png',
            'src/assets/largeIcon.png',
            'src/assets/extraLargeIcon.png',
            'src/assets/splashBackground.png'
        ];

        for (const file of requiredFiles) {
            const fullPath = path.join(rootDir, file);
            assert.ok(fs.existsSync(fullPath), `Required runtime file missing: ${file}`);
            const stat = fs.statSync(fullPath);
            assert.ok(stat.size > 0, `File is empty: ${file}`);
        }
    });

    test('3. Built .ipk archive exists and has valid ar header', () => {
        const ipkPath = path.join(rootDir, 'build', 'org.webosbrew.vkvideo.adfree_1.0.0_all.ipk');
        assert.ok(fs.existsSync(ipkPath), 'Built .ipk must exist');

        const fd = fs.openSync(ipkPath, 'r');
        const buffer = Buffer.alloc(8);
        fs.readSync(fd, buffer, 0, 8, 0);
        fs.closeSync(fd);

        // Debian/IPK archive magic signature is "!<arch>\n"
        const magic = buffer.toString('binary');
        assert.equal(magic, '!<arch>\n', 'IPK package must have valid AR header (!<arch>\\n)');
    });

    test('4. QR login modal has verification keypad wired to app.js', () => {
        const html = fs.readFileSync(path.join(srcDir, 'index.html'), 'utf8');
        const appJs = fs.readFileSync(path.join(srcDir, 'js', 'app.js'), 'utf8');
        const apiJs = fs.readFileSync(path.join(srcDir, 'js', 'api.js'), 'utf8');

        const ids = [
            'qr-modal', 'qr-canvas-container', 'qr-auth-code', 'qr-status',
            'qr-verification', 'qr-verification-code', 'qr-verification-error',
            'btn-qr-verify', 'btn-qr-backspace', 'btn-refresh-qr', 'btn-close-qr'
        ];
        for (const id of ids) {
            assert.ok(html.includes(`id="${id}"`), `Missing #${id} in index.html`);
        }
        const appReferencedIds = [
            'qr-modal', 'qr-canvas-container', 'qr-auth-code', 'qr-status',
            'qr-verification', 'qr-verification-code', 'qr-verification-error',
            'btn-qr-verify', 'btn-qr-backspace', 'btn-refresh-qr', 'btn-close-qr'
        ];
        for (const id of appReferencedIds) {
            assert.ok(appJs.includes(`'${id}'`), `app.js does not reference #${id}`);
        }
        for (const digit of '0123456789') {
            assert.ok(html.includes(`data-digit="${digit}"`), `Missing keypad digit ${digit} in index.html`);
        }
        assert.equal((html.match(/data-digit="/g) || []).length, 10, 'QR keypad must contain exactly 10 digit keys');
        assert.ok(appJs.includes("verificationCode.padEnd(6, '·')"), 'Verification code display is missing');
        assert.ok(appJs.includes('api.validateAuthCode('), 'app.js must call api.validateAuthCode');
        assert.ok(appJs.includes("res.verification"), 'app.js must handle VK status 5 (verification)');
        assert.ok(apiJs.includes("this.qrClientId = '51453752'"), 'QR flow must use the VK Desktop client 51453752');
        assert.ok(apiJs.includes('async exchangeSuperAppToken('), 'super_app_token fallback exchange is missing');
    });
});
