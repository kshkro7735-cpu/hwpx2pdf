/**
 * parser.js
 * Core HWPX Parsing Engine (100% Client-Side)
 * Decodes ZIP archive, parses OWPML XML structure, extracts embedded images, and maps styles to HTML.
 * Includes Windows path normalization and case-insensitive attribute checks for robust loading.
 * Supports blip/img and relationship mapping to resolve embedded images.
 */

class HwpxParser {
    constructor() {
        this.zip = null;
        this.charStyles = new Map(); // charPrID -> style object
        this.paraStyles = new Map(); // paraPrID -> style object
        this.borderFills = new Map(); // borderFillID -> color/fill style object
        this.images = new Map(); // binDataId -> base64 Data URL
        this.rels = new Map(); // basePath -> Map(rId -> targetPath)
        this.metadata = {
            title: '제목 없음',
            author: '알 수 없음',
            date: '-',
            pageCount: 1
        };
        this.logs = [];
    }

    /**
     * Resets the parser state for a new file.
     */
    reset() {
        this.zip = null;
        this.charStyles.clear();
        this.paraStyles.clear();
        this.borderFills.clear();
        this.images.clear();
        this.rels.clear();
        this.metadata = {
            title: '제목 없음',
            author: '알 수 없음',
            date: '-',
            pageCount: 1
        };
        this.logs = [];
    }

    /**
     * Add a diagnostic log message.
     */
    log(msg) {
        console.log(`[HwpxParser] ${msg}`);
        this.logs.push(msg);
        if (window.HwpxDiagCallback) {
            window.HwpxDiagCallback(msg);
        }
    }

    /**
     * Normalizes zip paths for both backslashes and leading slashes.
     */
    normalizePath(path) {
        if (!path) return '';
        // Replace backslashes with slashes and strip leading slash
        return path.replace(/\\/g, '/').replace(/^\//, '');
    }

    /**
     * Parses the HWPX file from a File object.
     * @param {File} file 
     * @param {Function} onProgress 
     * @returns {Promise<string>} Rendered HTML string
     */
    async parse(file, onProgress = () => {}) {
        this.reset();
        this.log(`파싱 시작: 파일명=${file.name}, 크기=${file.size} bytes`);
        
        onProgress('ZIP 파일 로드 중...', 10);
        this.zip = await JSZip.loadAsync(file);
        this.log(`ZIP 압축 파일 로드 성공. 파일 수: ${Object.keys(this.zip.files).length}개`);
        
        onProgress('문서 관계 설정 분석 중...', 25);
        await this.parseRelationships();
        
        onProgress('스타일 및 설정 파싱 중...', 40);
        await this.parseStylesAndHeader();
        
        onProgress('바이너리 이미지 추출 중...', 60);
        await this.extractImages();
        
        onProgress('문서 메타데이터 파싱 중...', 75);
        await this.parseMetadata();

        onProgress('본문 내용 변환 중...', 90);
        const htmlContent = await this.parseBodySections();
        
        onProgress('완료!', 100);
        return htmlContent;
    }

    /**
     * Parses OPC relationship (.rels) files to understand mapping between elements.
     */
    async parseRelationships() {
        const relFiles = Object.keys(this.zip.files).filter(name => {
            const norm = this.normalizePath(name).toLowerCase();
            return norm.endsWith('.rels');
        });

        this.log(`관계 정의 파일(.rels) 발견: ${relFiles.length}개`);

        for (const relPath of relFiles) {
            try {
                const xmlText = await this.zip.files[relPath].async('text');
                const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
                const relElements = this.getElementsByTagNameLocal(doc, 'Relationship');
                
                const pathMap = new Map();
                for (const el of relElements) {
                    const id = this.getAttributeInsensitive(el, 'Id');
                    const target = this.getAttributeInsensitive(el, 'Target');
                    if (id && target) {
                        pathMap.set(id, target);
                    }
                }
                
                const normRelPath = this.normalizePath(relPath);
                const directory = normRelPath.replace('/_rels/', '/').replace('_rels/', '').replace(/\/[^\/]+$/, '');
                this.rels.set(directory.toLowerCase(), pathMap);
                this.log(`- 관계 맵 구축: [${directory}]에 적용되는 관계 ${pathMap.size}개`);
            } catch (e) {
                this.log(`[오류] 관계 파일 파싱 실패 (${relPath}): ${e.message}`);
            }
        }
    }

    /**
     * Parses header.xml for style templates (charPr, paraPr, borderFill)
     */
    async parseStylesAndHeader() {
        const headerFileKey = Object.keys(this.zip.files).find(name => {
            const norm = this.normalizePath(name).toLowerCase();
            return norm === 'contents/header.xml';
        });
        
        if (!headerFileKey) {
            this.log('[경고] contents/header.xml 파일을 찾을 수 없습니다. 기본 스타일을 사용합니다.');
            return;
        }

        this.log(`header.xml 분석 시작...`);
        const xmlText = await this.zip.files[headerFileKey].async('text');
        const doc = new DOMParser().parseFromString(xmlText, 'text/xml');

        // 1. Parse Border Fills (background colors for tables, paragraphs)
        const borderFills = this.getElementsByTagNameLocal(doc, 'borderFill');
        for (const bf of borderFills) {
            const id = this.getAttributeInsensitive(bf, 'id');
            if (!id) continue;

            const fillBrush = this.getElementByTagNameLocal(bf, 'fillBrush');
            let backColor = '';

            if (fillBrush) {
                const winBrush = this.getElementByTagNameLocal(fillBrush, 'winBrush') || 
                                 this.getElementByTagNameLocal(fillBrush, 'windowBrush');
                if (winBrush) {
                    const faceColor = this.getAttributeInsensitive(winBrush, 'faceColor');
                    const bColor = this.getAttributeInsensitive(winBrush, 'backColor');
                    
                    if (faceColor && faceColor !== 'none') {
                        backColor = faceColor;
                    } else if (bColor && bColor !== 'none') {
                        backColor = bColor;
                    }
                }
            }

            this.borderFills.set(id, {
                backgroundColor: this.formatColor(backColor)
            });
        }
        this.log(`- 배경/테두리 스타일 맵 구축: ${this.borderFills.size}개`);

        // 2. Parse Character Properties (charPr)
        const charProperties = this.getElementsByTagNameLocal(doc, 'charPr');
        for (const cp of charProperties) {
            const id = this.getAttributeInsensitive(cp, 'id');
            if (!id) continue;

            const style = {};
            
            const textColor = this.getAttributeInsensitive(cp, 'textColor');
            if (textColor) {
                style.color = this.formatColor(textColor);
            }

            const height = this.getAttributeInsensitive(cp, 'height');
            if (height) {
                style.fontSize = `${parseFloat(height) / 100}pt`;
            }

            const bold = this.getElementByTagNameLocal(cp, 'bold');
            if (bold) {
                style.fontWeight = 'bold';
            }

            const italic = this.getElementByTagNameLocal(cp, 'italic');
            if (italic) {
                style.fontStyle = 'italic';
            }

            const underline = this.getElementByTagNameLocal(cp, 'underline');
            if (underline) {
                const uType = this.getAttributeInsensitive(underline, 'type');
                if (uType !== 'NONE') {
                    style.textDecoration = 'underline';
                }
            }

            const strikeout = this.getElementByTagNameLocal(cp, 'strikeout');
            if (strikeout) {
                const sShape = this.getAttributeInsensitive(strikeout, 'shape');
                if (sShape !== 'NONE') {
                    style.textDecoration = style.textDecoration ? 'underline line-through' : 'line-through';
                }
            }

            this.charStyles.set(id, style);
        }
        this.log(`- 글자 모양(charPr) 스타일 맵 구축: ${this.charStyles.size}개`);

        // 3. Parse Paragraph Properties (paraPr)
        const paraProperties = this.getElementsByTagNameLocal(doc, 'paraPr');
        for (const pp of paraProperties) {
            const id = this.getAttributeInsensitive(pp, 'id');
            if (!id) continue;

            const style = {};

            const align = this.getAttributeInsensitive(pp, 'align');
            if (align) {
                if (align.toLowerCase() === 'center') {
                    style.textAlign = 'center';
                } else if (align.toLowerCase() === 'right') {
                    style.textAlign = 'right';
                } else if (align.toLowerCase() === 'justify') {
                    style.textAlign = 'justify';
                } else {
                    style.textAlign = 'left';
                }
            }

            const lineSpacing = this.getAttributeInsensitive(pp, 'lineSpacing');
            if (lineSpacing) {
                style.lineHeight = `${parseFloat(lineSpacing) / 100}`;
            }

            const indent = this.getAttributeInsensitive(pp, 'indent');
            if (indent && parseFloat(indent) > 0) {
                style.textIndent = `${parseFloat(indent) / 100}pt`;
            }

            this.paraStyles.set(id, style);
        }
        this.log(`- 문단 모양(paraPr) 스타일 맵 구축: ${this.paraStyles.size}개`);
    }

    /**
     * Extracts all images in BinData/ and converts them to Base64 data URLs.
     */
    async extractImages() {
        const binDataFolder = 'bindata/';
        const imageFiles = Object.keys(this.zip.files).filter(name => {
            const norm = this.normalizePath(name).toLowerCase();
            return norm.startsWith(binDataFolder) && !this.zip.files[name].dir;
        });

        this.log(`BinData 폴더 내 이미지 파일 발견: ${imageFiles.length}개`);

        for (const imgPath of imageFiles) {
            try {
                const normPath = this.normalizePath(imgPath);
                const filename = normPath.substring(normPath.lastIndexOf('/') + 1);
                const fileExt = filename.substring(filename.lastIndexOf('.') + 1).toLowerCase();
                
                const content = await this.zip.files[imgPath].async('base64');
                const mimeType = this.getMimeTypeFromBase64(content, fileExt);
                const dataUrl = `data:${mimeType};base64,${content}`;
                
                // Store with filename key
                this.images.set(filename.toLowerCase(), dataUrl);
                // Store base name key
                const baseName = filename.substring(0, filename.lastIndexOf('.')).toLowerCase();
                this.images.set(baseName, dataUrl);
                
                this.log(`- 이미지 추출 완료: 파일명=${filename}, Mime=${mimeType}, Base64길이=${content.length}`);
            } catch (e) {
                this.log(`[오류] 이미지 추출 실패 (${imgPath}): ${e.message}`);
            }
        }
    }

    /**
     * Parses metadata (content.hpf or package metadata) if available.
     */
    async parseMetadata() {
        const hpfKey = Object.keys(this.zip.files).find(name => {
            const norm = this.normalizePath(name).toLowerCase();
            return norm.endsWith('content.hpf');
        });

        if (hpfKey) {
            try {
                const xmlText = await this.zip.files[hpfKey].async('text');
                const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
                
                const titleNode = this.getElementByTagNameLocal(doc, 'title');
                const creatorNode = this.getElementByTagNameLocal(doc, 'creator') || 
                                    this.getElementByTagNameLocal(doc, 'author');
                const dateNode = this.getElementByTagNameLocal(doc, 'date');

                if (titleNode) this.metadata.title = titleNode.textContent;
                if (creatorNode) this.metadata.author = creatorNode.textContent;
                if (dateNode) {
                    const rawDate = dateNode.textContent;
                    this.metadata.date = rawDate ? rawDate.split('T')[0] : '-';
                }
                this.log(`메타데이터 로드 성공: 제목=${this.metadata.title}, 작가=${this.metadata.author}`);
            } catch (e) {
                this.log(`[오류] 메타데이터 로드 실패: ${e.message}`);
            }
        }
    }

    /**
     * Parses all section files in Contents/ and converts them to HTML pages.
     * @returns {string} Rendered HTML markup
     */
    async parseBodySections() {
        const sectionFiles = Object.keys(this.zip.files)
            .filter(name => {
                const norm = this.normalizePath(name).toLowerCase();
                return norm.startsWith('contents/section') && norm.endsWith('.xml');
            })
            .sort((a, b) => {
                const numA = parseInt(a.replace(/\D/g, '')) || 0;
                const numB = parseInt(b.replace(/\D/g, '')) || 0;
                return numA - numB;
            });

        this.log(`본문 구역 파일(section*.xml) 발견: ${sectionFiles.length}개 (${sectionFiles.join(', ')})`);

        if (sectionFiles.length === 0) {
            return '<div class="preview-error">문서 본문(section.xml)을 찾을 수 없습니다.</div>';
        }

        this.metadata.pageCount = sectionFiles.length;
        let fullHtml = '';

        for (let i = 0; i < sectionFiles.length; i++) {
            const secPath = sectionFiles[i];
            try {
                this.log(`구역 ${i+1} 파싱 중: ${secPath}`);
                const xmlText = await this.zip.files[secPath].async('text');
                const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
                
                const renderRoot = this.getElementByTagNameLocal(doc, 'body') || 
                                   this.getElementByTagNameLocal(doc, 'section') || 
                                   doc.documentElement;

                if (renderRoot) {
                    const pageHtml = this.parseNode(renderRoot);
                    fullHtml += `<div class="a4-page" id="page-${i + 1}">${pageHtml}</div>`;
                }
            } catch (e) {
                this.log(`[오류] 구역 ${i+1} 파싱 실패: ${e.message}`);
                fullHtml += `<div class="a4-page"><p class="preview-error">구역 ${i+1} 파싱 실패: ${e.message}</p></div>`;
            }
        }

        return fullHtml;
    }

    /**
     * Recursively parses an OWPML XML node and generates HTML markup.
     * @param {Element} node 
     * @returns {string} HTML markup
     */
    parseNode(node) {
        if (!node) return '';
        
        let html = '';
        const tagName = node.localName ? node.localName.toLowerCase() : '';

        switch (tagName) {
            case 'body':
            case 'section':
                for (const child of node.children) {
                    html += this.parseNode(child);
                }
                break;

            case 'p':
                const paraPrId = this.getAttributeInsensitive(node, 'paraPrIDRef');
                let paraStyleStr = '';
                let paraClasses = ['hwpx-p'];

                if (paraPrId && this.paraStyles.has(paraPrId)) {
                    const style = this.paraStyles.get(paraPrId);
                    paraStyleStr = this.buildStyleString(style);
                }

                html += `<div class="${paraClasses.join(' ')}" style="${paraStyleStr}">`;
                for (const child of node.children) {
                    html += this.parseNode(child);
                }
                html += `</div>`;
                break;

            case 'run':
                const charPrId = this.getAttributeInsensitive(node, 'charPrIDRef');
                let runStyleStr = '';
                let runClasses = ['hwpx-run'];

                if (charPrId && this.charStyles.has(charPrId)) {
                    const style = this.charStyles.get(charPrId);
                    runStyleStr = this.buildStyleString(style);
                }

                html += `<span class="${runClasses.join(' ')}" style="${runStyleStr}">`;
                for (const child of node.children) {
                    html += this.parseNode(child);
                }
                html += `</span>`;
                break;

            case 't':
                html += this.escapeHtml(node.textContent);
                break;

            case 'tbl':
                html += `<table class="hwpx-table">`;
                for (const child of node.children) {
                    if (child.localName.toLowerCase() === 'tr') {
                        html += this.parseNode(child);
                    }
                }
                html += `</table>`;
                break;

            case 'tr':
                html += `<tr>`;
                for (const child of node.children) {
                    if (child.localName.toLowerCase() === 'tc') {
                        html += this.parseNode(child);
                    }
                }
                html += `</tr>`;
                break;

            case 'tc':
                let colSpan = 1;
                let rowSpan = 1;
                let cellStyleStr = '';

                const cellSpanEl = this.getElementByTagNameLocal(node, 'cellSpan');
                if (cellSpanEl) {
                    colSpan = parseInt(this.getAttributeInsensitive(cellSpanEl, 'colSpan')) || 1;
                    rowSpan = parseInt(this.getAttributeInsensitive(cellSpanEl, 'rowSpan')) || 1;
                }

                const borderFillId = this.getAttributeInsensitive(node, 'borderFillIDRef');
                if (borderFillId && this.borderFills.has(borderFillId)) {
                    const bf = this.borderFills.get(borderFillId);
                    if (bf.backgroundColor) {
                        cellStyleStr += `background-color: ${bf.backgroundColor};`;
                    }
                }

                html += `<td colspan="${colSpan}" rowspan="${rowSpan}" style="${cellStyleStr}">`;
                for (const child of node.children) {
                    html += this.parseNode(child);
                }
                html += `</td>`;
                break;

            case 'pic':
                // pic wrapper container: let children (blip/img) execute so they render the actual image.
                for (const child of node.children) {
                    html += this.parseNode(child);
                }
                break;

            case 'blip':
            case 'img':
            case 'binitem':
                // Handles actual image bindings
                const binDataId = this.getAttributeInsensitive(node, 'binDataIdRef') || 
                                  this.getAttributeInsensitive(node, 'binaryItemIDRef') ||
                                  this.getAttributeInsensitive(node, 'binaryitemidref') ||
                                  this.getAttributeInsensitive(node, 'binDataID') ||
                                  this.getAttributeInsensitive(node, 'binDataId') ||
                                  this.getAttributeInsensitive(node, 'embed') ||
                                  this.getAttributeInsensitive(node, 'r:embed');
                
                this.log(`이미지 태그 발견: <${tagName}>, binDataIdRef=${binDataId}`);
                
                if (binDataId) {
                    const imgUrl = this.resolveImage(binDataId);
                    if (imgUrl) {
                        this.log(`- 매핑 성공: binDataId=${binDataId}`);
                        html += `<div class="hwpx-img-container"><img class="hwpx-img" src="${imgUrl}" alt="embedded image" /></div>`;
                    } else {
                        this.log(`- [경고] 이미지 매핑 실패: binDataId=${binDataId}`);
                        html += `<span class="preview-error">[이미지 없음: ${binDataId}]</span>`;
                    }
                }
                break;

            default:
                for (const child of node.children) {
                    html += this.parseNode(child);
                }
                break;
        }

        return html;
    }

    /**
     * Resolves the binDataIdRef to a Base64 Image URL.
     * Searches relationships and zip contents direct.
     */
    resolveImage(binId) {
        if (!binId) return null;
        
        // 1. Try to resolve via relationship target path first
        let resolvedPath = binId;
        // Check local relation map matching 'contents' (standard) or others
        for (const [dir, pathMap] of this.rels.entries()) {
            if (pathMap.has(binId)) {
                resolvedPath = pathMap.get(binId);
                this.log(`  Relationship 매핑 확인: ${binId} -> ${resolvedPath}`);
                break;
            }
        }
        
        // 2. Extract filename from resolved path
        const cleanPath = this.normalizePath(resolvedPath);
        const filename = cleanPath.substring(cleanPath.lastIndexOf('/') + 1);
        const baseName = filename.substring(0, filename.lastIndexOf('.'));
        
        // 3. Search in images map
        const fileKey = filename.toLowerCase();
        const baseKey = baseName.toLowerCase();
        const rawKey = binId.toLowerCase();
        
        if (this.images.has(fileKey)) return this.images.get(fileKey);
        if (this.images.has(baseKey)) return this.images.get(baseKey);
        if (this.images.has(rawKey)) return this.images.get(rawKey);

        // 4. Numeric fallback (e.g. binId "1" -> "BIN0001" or "bin1")
        const numMatch = binId.match(/\d+/);
        if (numMatch) {
            const num = parseInt(numMatch[0]);
            const paddedKey = `bin${String(num).padStart(4, '0')}`;
            if (this.images.has(paddedKey)) return this.images.get(paddedKey);
            const genericKey = `bin${num}`;
            if (this.images.has(genericKey)) return this.images.get(genericKey);
        }

        // 5. Final substring match fallback
        for (const [name, url] of this.images.entries()) {
            if (name.includes(fileKey) || fileKey.includes(name) ||
                name.includes(baseKey) || baseKey.includes(name) ||
                name.includes(rawKey) || rawKey.includes(name)) {
                return url;
            }
        }

        return null;
    }

    /**
     * Helper to find all elements by localName (case-insensitive and namespace independent)
     */
    getElementsByTagNameLocal(parent, localName) {
        const results = [];
        if (!parent || typeof parent.getElementsByTagName !== 'function') return results;
        
        const elements = parent.getElementsByTagName('*');
        const searchName = localName.toLowerCase();
        for (let i = 0; i < elements.length; i++) {
            if (elements[i].localName && elements[i].localName.toLowerCase() === searchName) {
                results.push(elements[i]);
            }
        }
        return results;
    }

    /**
     * Helper to find a single element by localName (case-insensitive and namespace independent)
     */
    getElementByTagNameLocal(parent, localName) {
        if (!parent || typeof parent.getElementsByTagName !== 'function') return null;
        
        const elements = parent.getElementsByTagName('*');
        const searchName = localName.toLowerCase();
        for (let i = 0; i < elements.length; i++) {
            if (elements[i].localName && elements[i].localName.toLowerCase() === searchName) {
                return elements[i];
            }
        }
        return null;
    }

    /**
     * Helper to search for an attribute by name case-insensitively
     */
    getAttributeInsensitive(element, attrName) {
        if (!element || !element.attributes) return null;
        const attrs = element.attributes;
        const searchName = attrName.toLowerCase();
        for (let i = 0; i < attrs.length; i++) {
            if (attrs[i].name.toLowerCase() === searchName) {
                return attrs[i].value;
            }
        }
        return null;
    }

    /**
     * Converts CSS style object to inline CSS string.
     */
    buildStyleString(styleObj) {
        let str = '';
        for (const [key, val] of Object.entries(styleObj)) {
            if (val) {
                const cssKey = key.replace(/([A-Z])/g, '-$1').toLowerCase();
                str += `${cssKey}: ${val}; `;
            }
        }
        return str;
    }

    /**
     * Formats hex color string to valid CSS color.
     */
    formatColor(colorStr) {
        if (!colorStr) return '';
        if (colorStr.startsWith('#')) return colorStr;
        if (/^[0-9a-fA-F]{6}$/.test(colorStr)) {
            return `#${colorStr}`;
        }
        if (/^\d+$/.test(colorStr)) {
            const num = parseInt(colorStr);
            const hex = num.toString(16).padStart(6, '0');
            return `#${hex}`;
        }
        return colorStr;
    }

    /**
     * Mime Sniffing from Base64 headers to prevent octet-stream block.
     */
    getMimeTypeFromBase64(base64Content, filenameExt) {
        if (base64Content.startsWith('iVBORw0KGgo')) return 'image/png';
        if (base64Content.startsWith('/9j/')) return 'image/jpeg';
        if (base64Content.startsWith('R0lGOD')) return 'image/gif';
        if (base64Content.startsWith('Qk0')) return 'image/bmp';
        
        switch (filenameExt.toLowerCase()) {
            case 'png': return 'image/png';
            case 'jpg':
            case 'jpeg': return 'image/jpeg';
            case 'gif': return 'image/gif';
            case 'svg': return 'image/svg+xml';
            case 'bmp': return 'image/bmp';
            default: return 'image/jpeg'; // Default to jpeg as image fallback
        }
    }

    /**
     * Escapes XML/HTML text.
     */
    escapeHtml(text) {
        if (!text) return '';
        return text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }
}
