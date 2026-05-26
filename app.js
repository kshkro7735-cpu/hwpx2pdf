/**
 * app.js
 * Application Controller (UI Event Listeners, Preview Controller, and PDF Compiler)
 */

document.addEventListener('DOMContentLoaded', () => {
    // 1. DOM Elements
    const themeToggleBtn = document.getElementById('themeToggleBtn');
    const dropzone = document.getElementById('dropzone');
    const fileInput = document.getElementById('fileInput');
    const fileStatusContainer = document.getElementById('fileStatusContainer');
    const fileName = document.getElementById('fileName');
    const fileSize = document.getElementById('fileSize');
    const removeFileBtn = document.getElementById('removeFileBtn');
    const progressContainer = document.getElementById('progressContainer');
    const progressStatus = document.getElementById('progressStatus');
    const progressPercentage = document.getElementById('progressPercentage');
    const progressBar = document.getElementById('progressBar');
    
    // Metadata card
    const metaCard = document.getElementById('metaCard');
    const metaTitle = document.getElementById('metaTitle');
    const metaAuthor = document.getElementById('metaAuthor');
    const metaDate = document.getElementById('metaDate');
    const metaPageCount = document.getElementById('metaPageCount');
    
    // Diagnostic card
    const diagnosticCard = document.getElementById('diagnosticCard');
    const diagnosticToggle = document.getElementById('diagnosticToggle');
    const diagnosticLog = document.getElementById('diagnosticLog');
    const diagnosticArrow = document.getElementById('diagnosticArrow');
    
    // Options and actions
    const pdfFilename = document.getElementById('pdfFilename');
    const pdfMargin = document.getElementById('pdfMargin');
    const convertBtn = document.getElementById('convertBtn');
    
    // Viewport
    const previewViewport = document.getElementById('previewViewport');
    const previewPlaceholder = document.getElementById('previewPlaceholder');
    const previewContent = document.getElementById('previewContent');

    // 2. State & Parser Instance
    const parser = new HwpxParser();
    let currentFile = null;

    // Register global diagnostic logging callback
    window.HwpxDiagCallback = (msg) => {
        if (diagnosticLog) {
            diagnosticLog.textContent += msg + '\n';
            diagnosticLog.scrollTop = diagnosticLog.scrollHeight;
        }
    };

    // 3. Theme Toggle
    themeToggleBtn.addEventListener('click', () => {
        const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
        const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', newTheme);
        
        // Toggle icon
        const icon = themeToggleBtn.querySelector('i');
        if (newTheme === 'light') {
            icon.className = 'fa-solid fa-sun';
        } else {
            icon.className = 'fa-solid fa-moon';
        }
    });

    // Toggle Collapsible Diagnostics Card
    diagnosticToggle.addEventListener('click', () => {
        const isHidden = diagnosticLog.style.display === 'none';
        if (isHidden) {
            diagnosticLog.style.display = 'block';
            diagnosticArrow.className = 'fa-solid fa-chevron-up';
        } else {
            diagnosticLog.style.display = 'none';
            diagnosticArrow.className = 'fa-solid fa-chevron-down';
        }
    });

    // 4. Drag & Drop Handlers
    ['dragenter', 'dragover'].forEach(eventName => {
        dropzone.addEventListener(eventName, (e) => {
            e.preventDefault();
            e.stopPropagation();
            dropzone.classList.add('dragover');
        }, false);
    });

    ['dragleave', 'drop'].forEach(eventName => {
        dropzone.addEventListener(eventName, (e) => {
            e.preventDefault();
            e.stopPropagation();
            dropzone.classList.remove('dragover');
        }, false);
    });

    dropzone.addEventListener('drop', (e) => {
        const dt = e.dataTransfer;
        const files = dt.files;
        if (files.length > 0) {
            handleFileSelect(files[0]);
        }
    });

    dropzone.addEventListener('click', () => {
        fileInput.click();
    });

    fileInput.addEventListener('change', (e) => {
        if (e.target.files.length > 0) {
            handleFileSelect(e.target.files[0]);
        }
    });

    // 5. Remove file action
    removeFileBtn.addEventListener('click', () => {
        resetAppState();
    });

    // 6. Margin Selector - Live preview margin update
    pdfMargin.addEventListener('change', () => {
        updatePreviewMargins();
    });

    // 7. PDF Conversion Action
    convertBtn.addEventListener('click', async () => {
        if (!currentFile) return;
        
        try {
            setLoadingState(true);
            
            const filename = pdfFilename.value.trim() || 'converted_document.pdf';
            const marginValue = parseFloat(pdfMargin.value);
            const qualityValue = document.getElementById('pdfQuality').value; // high, medium, low
            
            // Set margins live in preview before capturing
            updatePreviewMargins(marginValue);
            
            // Store original image sources for restoration
            const originalSrcMap = new Map();
            const imgElements = previewContent.querySelectorAll('img.hwpx-img');
            
            if (qualityValue === 'medium' || qualityValue === 'low') {
                let maxWidth = 1600;
                let quality = 0.85;
                if (qualityValue === 'low') {
                    maxWidth = 1000;
                    quality = 0.6;
                }
                
                window.HwpxDiagCallback(`PDF 용량 줄이기 실행 (${qualityValue} 모드): 이미지 최대 너비 ${maxWidth}px, 품질 ${Math.round(quality * 100)}% 압축 시작...`);
                
                let compressedCount = 0;
                for (let i = 0; i < imgElements.length; i++) {
                    const img = imgElements[i];
                    const originalSrc = img.src;
                    if (originalSrc && originalSrc.startsWith('data:')) {
                        originalSrcMap.set(img, originalSrc);
                        try {
                            const compressedSrc = await compressBase64Image(originalSrc, maxWidth, quality);
                            
                            // 이미지 src 변경이 브라우저에 등록되고 완전히 로드될 때까지 대기하여 레이아웃 어긋남 방지
                            const loadPromise = new Promise(resolve => {
                                img.addEventListener('load', resolve, { once: true });
                                img.addEventListener('error', resolve, { once: true });
                            });
                            img.src = compressedSrc;
                            await loadPromise;
                            
                            compressedCount++;
                        } catch (err) {
                            window.HwpxDiagCallback(`[경고] 이미지 ${i+1} 압축 실패: ${err.message}`);
                        }
                    }
                }
                window.HwpxDiagCallback(`총 ${compressedCount}개의 이미지 압축을 완료했습니다.`);
            }
            
            // Determine html2pdf scale and image quality options
            // 모든 화질 모드에서 배율을 2.0으로 완전히 고정하여 subpixel 계산 오류 및 불필요한 페이지 나뉨 현상을 원천 차단합니다.
            let scale = 2.0; 
            let pdfImageQuality = 0.98;
            if (qualityValue === 'medium') {
                pdfImageQuality = 0.85;
            } else if (qualityValue === 'low') {
                pdfImageQuality = 0.75;
            }
            
            window.HwpxDiagCallback(`PDF 컴파일 중 (html2canvas 배율: ${scale}, PDF 캡처 화질: ${Math.round(pdfImageQuality * 100)}%)...`);
            
            // Configure html2pdf
            const opt = {
                margin:       marginValue, // Use built-in margin for clean multi-page headers/footers
                filename:     filename,
                image:        { type: 'jpeg', quality: pdfImageQuality },
                html2canvas:  { 
                    scale: scale, 
                    useCORS: true,
                    letterRendering: true,
                    backgroundColor: '#ffffff'
                },
                jsPDF:        { unit: 'mm', format: 'a4', orientation: 'portrait' },
                pagebreak:    { 
                    mode: ['css', 'legacy'], 
                    before: '.a4-page',
                    avoid: ['.hwpx-p', 'tr', '.hwpx-img-container', 'table'] 
                }
            };
            
            // Set margins live in CSS variables on preview container before capturing
            previewContent.style.setProperty('--pdf-margin', `${marginValue}mm`);
            
            // Run PDF generation with printing class active to strip layout margins/shadows
            previewContent.classList.add('html2pdf-printing');
            try {
                await html2pdf().set(opt).from(previewContent).save();
            } finally {
                previewContent.classList.remove('html2pdf-printing');
                previewContent.style.removeProperty('--pdf-margin');
            }
            
            // Restore original images
            if (originalSrcMap.size > 0) {
                for (const [img, originalSrc] of originalSrcMap.entries()) {
                    img.src = originalSrc;
                }
                window.HwpxDiagCallback(`미리보기 화면의 이미지를 원본 화질로 복구했습니다.`);
            }
            
        } catch (error) {
            console.error('PDF Conversion error:', error);
            alert('PDF 변환에 실패했습니다: ' + error.message);
        } finally {
            setLoadingState(false);
        }
    });

    // 8. Core File Parser Controller
    async function handleFileSelect(file) {
        if (!file.name.toLowerCase().endsWith('.hwpx')) {
            alert('올바른 HWPX 파일을 업로드해주세요.');
            return;
        }

        currentFile = file;
        
        // Show status card
        dropzone.style.display = 'none';
        fileStatusContainer.style.display = 'block';
        fileName.textContent = file.name;
        fileSize.textContent = formatBytes(file.size);
        
        // Reset and show Diagnostics panel
        diagnosticCard.style.display = 'block';
        diagnosticLog.textContent = '';
        
        // Disable controls during parsing
        convertBtn.disabled = true;
        
        try {
            // Run parser
            const html = await parser.parse(file, (status, percent) => {
                progressStatus.textContent = status;
                progressPercentage.textContent = `${percent}%`;
                progressBar.style.width = `${percent}%`;
            });

            // Fill Metadata
            metaCard.style.display = 'block';
            metaTitle.textContent = parser.metadata.title || file.name.replace('.hwpx', '');
            metaAuthor.textContent = parser.metadata.author || '알 수 없음';
            metaDate.textContent = parser.metadata.date || '-';
            metaPageCount.textContent = `${parser.metadata.pageCount} 페이지`;

            // Display content in preview pane
            previewPlaceholder.style.display = 'none';
            previewContent.innerHTML = html;
            previewContent.style.display = 'block';

            // Apply selected margins to parsed pages
            updatePreviewMargins();

            // Set suggested PDF filename
            const cleanName = file.name.substring(0, file.name.lastIndexOf('.'));
            pdfFilename.value = `${cleanName}.pdf`;

            // Enable conversion button
            convertBtn.disabled = false;
            progressStatus.textContent = '파싱 완료';
            
        } catch (error) {
            console.error('HWPX Parsing error:', error);
            progressStatus.textContent = '변환 실패';
            progressBar.style.width = '100%';
            progressBar.style.backgroundColor = 'var(--error)';
            alert('파일 분석에 실패했습니다. 올바른 HWPX 파일 구조인지 확인해주세요.\n오류: ' + error.message);
            resetAppState();
        }
    }

    // 9. Helpers
    function compressBase64Image(base64Str, maxWidth, quality) {
        return new Promise((resolve) => {
            // MIME 타입 추출
            const mimeMatch = base64Str.match(/^data:([^;]+);base64,/);
            const mimeType = mimeMatch ? mimeMatch[1].toLowerCase() : 'image/jpeg';

            // SVG 벡터 이미지는 압축하거나 해상도를 조절하면 깨지므로 그대로 반환
            if (mimeType.includes('svg') || mimeType.includes('xml')) {
                resolve(base64Str);
                return;
            }

            const img = new Image();
            img.onload = () => {
                let width = img.width;
                let height = img.height;
                
                const isLossless = mimeType.includes('png') || mimeType.includes('gif');
                
                // 원본 가로 폭이 제한값보다 작고 PNG/GIF 등 무손실 포맷이면 화질 저하를 방지하기 위해 압축하지 않고 원본 그대로 사용
                if (width <= maxWidth && isLossless) {
                    resolve(base64Str);
                    return;
                }
                
                // 목표 크기 계산
                let targetWidth = width;
                let targetHeight = height;
                if (width > maxWidth) {
                    targetHeight = Math.round((height * maxWidth) / width);
                    targetWidth = maxWidth;
                }

                // 단계적 리사이징 (Step-down progressive resizing)을 사용하여 픽셀 깨짐(계단 현상) 방지
                let src = img;
                let curWidth = width;
                let curHeight = height;

                while (curWidth > targetWidth * 2) {
                    const nextWidth = Math.round(curWidth / 2);
                    const nextHeight = Math.round(curHeight / 2);
                    
                    const tempCanvas = document.createElement('canvas');
                    tempCanvas.width = nextWidth;
                    tempCanvas.height = nextHeight;
                    const tempCtx = tempCanvas.getContext('2d');
                    
                    tempCtx.imageSmoothingEnabled = true;
                    tempCtx.imageSmoothingQuality = 'high';
                    tempCtx.drawImage(src, 0, 0, nextWidth, nextHeight);
                    
                    src = tempCanvas;
                    curWidth = nextWidth;
                    curHeight = nextHeight;
                }

                // 최종 캔버스에 그리기
                const canvas = document.createElement('canvas');
                canvas.width = targetWidth;
                canvas.height = targetHeight;
                const ctx = canvas.getContext('2d');

                let exportType = 'image/jpeg';
                if (isLossless || mimeType.includes('webp')) {
                    exportType = 'image/png'; // 투명 배경 보존을 위해 PNG로 내보냄
                    ctx.clearRect(0, 0, targetWidth, targetHeight);
                } else {
                    ctx.fillStyle = '#ffffff';
                    ctx.fillRect(0, 0, targetWidth, targetHeight);
                }

                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(src, 0, 0, targetWidth, targetHeight);

                // PNG는 quality 인자를 무시하지만 크기 축소를 통해 파일 용량이 줄어듦
                // JPEG의 경우 설정한 압축률을 적용
                const compressedDataUrl = canvas.toDataURL(exportType, exportType === 'image/jpeg' ? quality : undefined);
                resolve(compressedDataUrl);
            };
            img.onerror = () => {
                resolve(base64Str);
            };
            img.src = base64Str;
        });
    }

    function updatePreviewMargins(customMargin = null) {
        const marginVal = customMargin !== null ? customMargin : parseFloat(pdfMargin.value);
        const pages = previewContent.querySelectorAll('.a4-page');
        pages.forEach(page => {
            page.style.padding = `${marginVal}mm`;
        });
    }

    function setLoadingState(isLoading) {
        if (isLoading) {
            convertBtn.disabled = true;
            const textEl = convertBtn.querySelector('span');
            const iconEl = convertBtn.querySelector('i');
            textEl.textContent = 'PDF 생성 중...';
            iconEl.className = 'fa-solid fa-circle-notch spinner';
        } else {
            convertBtn.disabled = false;
            const textEl = convertBtn.querySelector('span');
            const iconEl = convertBtn.querySelector('i');
            textEl.textContent = 'PDF 변환 및 다운로드';
            iconEl.className = 'fa-solid fa-file-pdf';
        }
    }

    function resetAppState() {
        currentFile = null;
        fileInput.value = '';
        
        // Reset UI
        dropzone.style.display = 'block';
        fileStatusContainer.style.display = 'none';
        progressBar.style.width = '0%';
        progressBar.style.backgroundColor = '';
        metaCard.style.display = 'none';
        diagnosticCard.style.display = 'none';
        diagnosticLog.style.display = 'none';
        diagnosticArrow.className = 'fa-solid fa-chevron-down';
        
        // Reset preview
        previewContent.innerHTML = '';
        previewContent.style.display = 'none';
        previewPlaceholder.style.display = 'flex';
        
        // Reset input fields
        pdfFilename.value = '';
        convertBtn.disabled = true;
        
        parser.reset();
    }

    function formatBytes(bytes, decimals = 2) {
        if (bytes === 0) return '0 Bytes';
        const k = 1024;
        const dm = decimals < 0 ? 0 : decimals;
        const sizes = ['Bytes', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
    }
});
