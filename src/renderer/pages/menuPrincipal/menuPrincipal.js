import { supabase } from '../../scripts/supabaseClient.js';
import { t } from '../../scripts/i18n.js';
import { initNoticias, setMenuPrincipalActive } from './noticias.js';

let imagenesHero = [];
let indiceActual = 0;
const TIEMPO_ROTACION = 7000; 


async function iniciarCarruselHero() {
    const heroImg = document.getElementById('hero-image-dynamic');
    if (!heroImg) return;

    try {
        // Verificación rápida de conexión antes de llamar a Supabase
        if (!navigator.onLine) {
            throw new Error(t('offline.sinConexion'));
        }

        const { data, error } = await supabase
            .from('main_menu_hero')
            .select('imgur_url')
            .eq('is_active', true);

        if (error) throw error;

        if (data && data.length > 0) {
            imagenesHero = data.map(item => item.imgur_url);
            imagenesHero.sort(() => Math.random() - 0.5); 

            rotarImagen(); 
            setInterval(rotarImagen, TIEMPO_ROTACION);
        } else {
            lanzarBackup(heroImg);
        }
    } catch (err) {
        console.warn('Cargando imagen local (Offline/Error):', err.message);
        lanzarBackup(heroImg);
    }
}

function rotarImagen() {
    const heroImg = document.getElementById('hero-image-dynamic');
    if (imagenesHero.length === 0) return;

    const urlSiguiente = imagenesHero[indiceActual];

    // Desvanecer y quitar animación para resetearla (efecto de crecimiento)
    heroImg.style.opacity = '0';
    heroImg.style.animation = 'none'; 

    setTimeout(() => {
        const nuevaImg = new Image();
        nuevaImg.src = urlSiguiente;
        
        nuevaImg.onload = () => {
            heroImg.src = urlSiguiente;
            heroImg.style.opacity = '1';
            
            // Forzamos reflow para reiniciar la animación CSS heroGrow
            void heroImg.offsetWidth; 
            heroImg.style.animation = 'heroGrow 12s linear infinite';
        };

        nuevaImg.onerror = () => {
            console.error("Error cargando imagen de Imgur, saltando a la siguiente...");
            indiceActual = (indiceActual + 1) % imagenesHero.length;
            rotarImagen(); // Intentamos con la siguiente
        };

        indiceActual = (indiceActual + 1) % imagenesHero.length;
    }, 800);
}

// FUNCIÓN DE RESPALDO (Offline o Fallo de DB)
function lanzarBackup(element) {
    // Apuntamos a tu nueva imagen local "john.png"
    element.src = "../../res/assets/mainMenu/john.png";
    element.style.opacity = '1';
    
}

iniciarCarruselHero();

// Inicializar noticias al cargar la página
//initNoticias();

// Escuchar evento de navegación para no mostrar noticias si ya se ha navegado
document.addEventListener('pageReady', (e) => {
    if (e.detail?.pagina === 'menuPrincipal') {
        setMenuPrincipalActive(e.detail?.pagina === 'menuPrincipal');
    }
});

// ══════════════════════════════════════════════
// AVISO LEGAL MODAL
// ══════════════════════════════════════════════
document.addEventListener('click', (e) => {
    const btnLegal = e.target.closest('.nav-btn[data-i18n="inicio.aviso-legal"]');
    if (btnLegal) {
        e.preventDefault();
        const modal = document.getElementById('legal-modal');
        if (modal) {
            modal.classList.add('open');
            // Foco en el botón de cerrar para accesibilidad
            const closeBtn = document.getElementById('legal-close');
            if (closeBtn) closeBtn.focus();
        }
    }
});

// Cerrar modal con el botón X
document.getElementById('legal-close')?.addEventListener('click', cerrarLegalModal);

// Cerrar modal al hacer clic fuera del panel (en el overlay)
document.getElementById('legal-modal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) cerrarLegalModal();
});

// Cerrar con tecla Escape
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const modal = document.getElementById('legal-modal');
        if (modal?.classList.contains('open')) cerrarLegalModal();
    }
});

function cerrarLegalModal() {
    const modal = document.getElementById('legal-modal');
    if (modal) modal.classList.remove('open');
}


//FUNCION ASOCIADA AL BOTON DE DISCORD
document.addEventListener('click', (e) => {
    const btnDiscord = e.target.closest('.join-btn');
    if (btnDiscord) {
        window.api.ejecutar('abrirLink', 'https://discord.gg/JBB2pTNTqK');
    }
});

//FUNCION ASOCIADA AL BOTON DE DONACIONES
document.addEventListener('click', (e) => {
    const btnDonar = e.target.closest('.nav-btn[data-i18n="inicio.donar"]');
    if (btnDonar) {
        window.api.ejecutar('abrirLink', 'https://ko-fi.com/lightningfast');
    }
});

// ══════════════════════════════════════════════
// CHANGELOG MODAL
// ══════════════════════════════════════════════
const CHANGELOG_URL = 'https://gist.githubusercontent.com/LightnigFast/49c9d94c2f90fcafb61aa73a81bcc40b/raw/changelog.json';

// VARIABLES GLOBALES PARA PAGINACIÓN
let t_changelogData = []; // Guarda el JSON completo descargado
let itemsMostrados = 1;   // Cantidad inicial de versiones a renderizar (Respeta tu ajuste)

// Abrir modal de changelog (Escuchador global de clics)
document.addEventListener('click', (e) => {
    const btnChangelog = e.target.closest('.nav-btn[data-i18n="inicio.cambios"]');
    if (btnChangelog) {
        e.preventDefault();
        const modal = document.getElementById('changelog-modal');
        if (modal) {
            modal.classList.add('open');
            // Cargar changelog si no se ha cargado antes
            const content = document.getElementById('changelog-content');
            if (content && !content.dataset.loaded) {
                cargarChangelog();
            }
            // Foco en el botón de cerrar para accesibilidad
            const closeBtn = document.getElementById('changelog-close');
            if (closeBtn) closeBtn.focus();
        }
    }
});

// Cerrar modal con el botón X (Con protección opcional '?')
document.getElementById('changelog-close')?.addEventListener('click', cerrarChangelogModal);

// Cerrar modal al hacer clic fuera del panel (en el overlay)
document.getElementById('changelog-modal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) cerrarChangelogModal();
});

// Cerrar con tecla Escape
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const modal = document.getElementById('changelog-modal');
        if (modal?.classList.contains('open')) cerrarChangelogModal();
    }
});

function cerrarChangelogModal() {
    const modal = document.getElementById('changelog-modal');
    if (modal) modal.classList.remove('open');
}

// Cargar changelog desde el gist de GitHub
async function cargarChangelog() {
    const content = document.getElementById('changelog-content');
    if (!content) return;

    // Mostrar loading
    content.innerHTML = `
        <div class="changelog-loading">
            <div class="loading-spinner"></div>
            <p data-i18n="changelog.cargando">Cargando novedades...</p>
        </div>
    `;

    try {
        // Verificación de conexión
        if (!navigator.onLine) {
            throw new Error(t('offline.sinConexion'));
        }

        // TRUCO: Le metemos el timestamp a la URL del Gist
        const urlSinCache = `${CHANGELOG_URL}?t=${new Date().getTime()}`;
        const response = await fetch(urlSinCache, {
            cache: 'no-store', // Fuerza al navegador a ignorar la caché por completo
            headers: {
                'Cache-Control': 'no-cache',
                'Pragma': 'no-cache'
            }
        });
        
        if (!response.ok) {
            throw new Error(`Error HTTP: ${response.status}`);
        }

        const changelogData = await response.json();
        
        // CORREGIDO: Guardamos los datos globalmente pero ya NO sobreescribimos itemsMostrados aquí
        t_changelogData = changelogData;
        
        // Marcar como cargado
        content.dataset.loaded = 'true';
        
        // Renderizar el changelog
        renderizarChangelog(content);

    } catch (error) {
        console.error('Error cargando changelog:', error);
        mostrarErrorChangelog(content, error.message);
    }
}

// Renderizar las entradas del changelog de manera segmentada
// Renderizar las entradas del changelog de manera segmentada
function renderizarChangelog(container) {
    if (!t_changelogData || !Array.isArray(t_changelogData) || t_changelogData.length === 0) {
        container.innerHTML = `
            <div class="changelog-error">
                <p>${t('changelog.sinNovedades')}</p>
            </div>
        `;
        return;
    }

    // 1. FILTRAR: Solo nos quedamos con las entradas que NO tengan "visible: false"
    const entradasVisibles = t_changelogData.filter(entry => entry.visible !== false);

    if (entradasVisibles.length === 0) {
        container.innerHTML = `
            <div class="changelog-error">
                <p>${t('changelog.sinNovedades')}</p>
            </div>
        `;
        return;
    }

    let html = '';
    const imageTimestamp = new Date().getTime();

    // 2. PAGINAR: Cortamos el array filtrado según las que correspondan mostrar
    const itemsAPintar = entradasVisibles.slice(0, itemsMostrados);

    itemsAPintar.forEach(entry => {
        html += `<div class="changelog-entry">`;
        
        html += `<div>`;
        html += `<span class="changelog-version">${escapeHtml(entry.version || '')}</span>`;
        if (entry.date) {
            html += `<span class="changelog-date">${escapeHtml(entry.date)}</span>`;
        }
        html += `</div>`;
        
        if (entry.title) {
            html += `<h3 class="changelog-entry-title">${escapeHtml(entry.title)}</h3>`;
        }
        
        if (entry.body && Array.isArray(entry.body)) {
            entry.body.forEach(item => {
                switch (item.type) {
                    case 'text':
                        html += `<p class="changelog-text">${escapeHtml(item.value)}</p>`;
                        break;
                    
                    case 'subtitle':
                        html += `<h4 class="changelog-subtitle">${escapeHtml(item.value)}</h4>`;
                        break;
                    
                    case 'image':
                        const limpiaUrl = item.value.replace(/"/g, '&quot;');
                        html += `<img src="${limpiaUrl}?t=${imageTimestamp}" alt="Changelog image" class="changelog-image" loading="lazy">`;
                        break;
                    
                    case 'video':
                        const limpiaVideoUrl = item.value.replace(/"/g, '&quot;');
                        html += `
                            <video src="${limpiaVideoUrl}?t=${imageTimestamp}" 
                                class="changelog-video" 
                                autoplay 
                                loop 
                                muted 
                                playsinline>
                            </video>
                        `;
                        break;
                    
                    case 'list':
                        if (Array.isArray(item.value)) {
                            html += `<ul class="changelog-list">`;
                            item.value.forEach(listItem => {
                                html += `<li>${escapeHtml(listItem)}</li>`;
                            });
                            html += `</ul>`;
                        }
                        break;
                }
            });
        }
        
        html += `</div>`;
    });

    // 3. COMPARAR CON FILTRADOS: El botón solo sale si quedan más elementos *visibles* por mostrar
    if (entradasVisibles.length > itemsMostrados) {
        html += `
            <div class="changelog-ver-mas-container" style="text-align: center; margin: 25px 0 10px 0;">
                <button id="btn-changelog-ver-mas" class="changelog-retry-btn" data-i18n="changelog.versiones-anteriores">
                </button>
            </div>
        `;
    }

    container.innerHTML = html;

    const btnVerMas = document.getElementById('btn-changelog-ver-mas');
    if (btnVerMas) {
        btnVerMas.onclick = verMasActualizaciones;
        // Aplicar traducción manualmente ya que el elemento se crea dinámicamente
        btnVerMas.textContent = t('changelog.versiones-anteriores');
    }
}

// Función encargada de aumentar el límite y volver a renderizar
function verMasActualizaciones() {
    itemsMostrados += 5; // Al darle clic, expande de 5 en 5 versiones más
    const content = document.getElementById('changelog-content');
    if (content) {
        renderizarChangelog(content);
    }
}

// Mostrar error con opción de reintentar de forma segura
function mostrarErrorChangelog(container, mensaje) {
    container.innerHTML = `
        <div class="changelog-error">
            <p>${t('changelog.error')}</p>
            <p style="font-size: 0.8vw; margin-top: 8px;">${escapeHtml(mensaje)}</p>
            <button id="btn-changelog-retry" class="changelog-retry-btn">
                ${t('changelog.reintentar')}
            </button>
        </div>
    `;

    const btnRetry = document.getElementById('btn-changelog-retry');
    if (btnRetry) {
        btnRetry.textContent = t('changelog.reintentar');
        btnRetry.onclick = cargarChangelog;
    }
}

// Función auxiliar para escapar HTML y prevenir XSS
function escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

// ══════════════════════════════════════════════
// CENTRO DE AYUDA MODAL
// ══════════════════════════════════════════════
// 🚀 URL Limpia: Siempre descargará la última versión que guardes en GitHub
const HELP_URL = 'https://gist.githubusercontent.com/LightnigFast/e08dc2f1c128c08688558e132b5c0583/raw/centro_ayuda.json';
let helpData = null;
let helpCurrentView = 'categories'; // 'categories' | 'subcategories' | 'questions'
let helpCurrentCategory = null;
let helpCurrentSubcategory = null;

// Abrir modal de centro de ayuda
document.addEventListener('click', (e) => {
    const btnHelp = e.target.closest('.nav-btn[data-i18n="inicio.guia-rapida"]');
    if (btnHelp) {
        e.preventDefault();
        const modal = document.getElementById('help-modal');
        if (modal) {
            modal.classList.add('open');
            // Cargar datos si no se ha cargado antes
            const content = document.getElementById('help-content');
            if (content && !content.dataset.loaded) {
                cargarCentroAyuda();
            }
            // Foco en el botón de cerrar para accesibilidad
            const closeBtn = document.getElementById('help-close');
            if (closeBtn) closeBtn.focus();
        }
    }
});

// Cerrar modal con el botón X
document.getElementById('help-close')?.addEventListener('click', cerrarAyudaModal);

// Cerrar modal al hacer clic fuera del panel (en el overlay)
document.getElementById('help-modal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) cerrarAyudaModal();
});

// Cerrar con tecla Escape
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const modal = document.getElementById('help-modal');
        if (modal?.classList.contains('open')) cerrarAyudaModal();
    }
});

function cerrarAyudaModal() {
    const modal = document.getElementById('help-modal');
    if (modal) {
        modal.classList.remove('open');
        // Resetear estado al cerrar
        helpCurrentView = 'categories';
        helpCurrentCategory = null;
        helpCurrentSubcategory = null;
    }
}

// Cargar datos del centro de ayuda desde el gist
async function cargarCentroAyuda() {
    const content = document.getElementById('help-content');
    if (!content) return;

    // Mostrar loading
    content.innerHTML = `
        <div class="help-loading">
            <div class="loading-spinner"></div>
            <p data-i18n="ayuda.cargando">Cargando centro de ayuda...</p>
        </div>
    `;

    try {
        // Verificación de conexión
        if (!navigator.onLine) {
            throw new Error(t('offline.sinConexion'));
        }

        // Añadir timestamp para evitar caché
        const urlSinCache = `${HELP_URL}?t=${new Date().getTime()}`;
        const response = await fetch(urlSinCache, {
            cache: 'no-store',
            headers: {
                'Cache-Control': 'no-cache',
                'Pragma': 'no-cache'
            }
        });

        if (!response.ok) {
            throw new Error(`Error HTTP: ${response.status}`);
        }

        const data = await response.json();
        helpData = data.centro_ayuda;
        
        // Marcar como cargado
        content.dataset.loaded = 'true';
        
        // Renderizar vista inicial (categorías)
        renderizarCategorias(content);

    } catch (error) {
        console.error('Error cargando centro de ayuda:', error);
        mostrarErrorAyuda(content, error.message);
    }
}

// Renderizar categorías principales
function renderizarCategorias(container) {
    if (!helpData || !helpData.categorias) {
        container.innerHTML = `
            <div class="help-error">
                <p>${t('ayuda.sinCategorias')}</p>
            </div>
        `;
        return;
    }

    // Actualizar estado
    helpCurrentView = 'categories';
    helpCurrentCategory = null;
    helpCurrentSubcategory = null;

    let html = '';

    // Mensaje de bienvenida
    if (helpData.mensaje_bienvenida) {
        html += `<div class="help-welcome">${escapeHtml(helpData.mensaje_bienvenida)}</div>`;
    }

    // Lista de categorías
    html += '<div class="help-categories">';
    
    helpData.categorias.forEach(categoria => {
        html += `
            <button class="help-category-btn" data-category-id="${escapeHtml(categoria.id)}">
                ${escapeHtml(categoria.nombre)}
            </button>
        `;
    });
    
    html += '</div>';

    container.innerHTML = html;

    // Agregar event listeners a las categorías
    const categoryButtons = container.querySelectorAll('.help-category-btn');
    categoryButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const categoryId = btn.dataset.categoryId;
            const categoria = helpData.categorias.find(cat => cat.id === categoryId);
            if (categoria) {
                renderizarSubcategorias(container, categoria);
            }
        });
    });
}

// Renderizar subcategorías de una categoría
function renderizarSubcategorias(container, categoria) {
    // Actualizar estado
    helpCurrentView = 'subcategories';
    helpCurrentCategory = categoria;
    helpCurrentSubcategory = null;

    let html = '';

    // Breadcrumb
    html += `
        <div class="help-breadcrumb">
            <button class="help-breadcrumb-back" onclick="volverAtras()">← Volver</button>
            <span class="help-breadcrumb-separator">/</span>
            <span class="help-breadcrumb-current">${escapeHtml(categoria.nombre)}</span>
        </div>
    `;

    // Recopilar todas las preguntas de todas las subcategorías
    const todasLasPreguntas = [];
    let tieneSubcategoriasConNombre = false;

    if (categoria.subcategorias && categoria.subcategorias.length > 0) {
        categoria.subcategorias.forEach((sub) => {
            // Verificar si la subcategoría tiene nombre (es una subcategoría real)
            if (sub.nombre && sub.nombre.trim() !== '') {
                tieneSubcategoriasConNombre = true;
            }
            
            // Recopilar preguntas de esta subcategoría
            if (sub.preguntas && sub.preguntas.length > 0) {
                sub.preguntas.forEach(pregunta => {
                    todasLasPreguntas.push(pregunta);
                });
            }
        });
    }

    // Si no hay subcategorías con nombre, mostrar todas las preguntas directamente
    if (!tieneSubcategoriasConNombre && todasLasPreguntas.length > 0) {
        // Mostrar todas las preguntas directamente
        html += `<div class="help-section-title">${escapeHtml(categoria.nombre)}</div>`;
        
        // Lista de preguntas con contenedor de respuesta individual
        todasLasPreguntas.forEach(pregunta => {
            html += `
                <div class="help-question-wrapper">
                    <button class="help-question-btn" data-pregunta-id="${escapeHtml(pregunta.id)}">
                        ${escapeHtml(pregunta.titulo)}
                    </button>
                    <div class="help-answer-container" id="answer-${escapeHtml(pregunta.id)}" style="display: none;"></div>
                </div>
            `;
        });

        container.innerHTML = html;

        // Agregar event listeners a las preguntas
        const questionButtons = container.querySelectorAll('.help-question-btn');
        questionButtons.forEach(btn => {
            btn.addEventListener('click', () => {
                const preguntaId = btn.dataset.preguntaId;
                const pregunta = todasLasPreguntas.find(p => p.id === preguntaId);
                
                if (pregunta) {
                    // Cerrar todas las respuestas abiertas
                    document.querySelectorAll('.help-answer-container').forEach(container => {
                        container.style.display = 'none';
                        container.innerHTML = '';
                    });
                    
                    // Remover clase active de todos los botones
                    questionButtons.forEach(b => b.classList.remove('active'));
                    
                    // Activar este botón
                    btn.classList.add('active');
                    
                    // Mostrar respuesta en el contenedor específico de esta pregunta
                    const answerContainer = document.getElementById(`answer-${preguntaId}`);
                    if (answerContainer) {
                        mostrarRespuestaEnContenedor(answerContainer, pregunta);
                        answerContainer.style.display = 'block';
                        
                        // Scroll suave hacia la respuesta
                        setTimeout(() => {
                            answerContainer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                        }, 100);
                    }
                }
            });
        });
        return;
    }

    // Si hay subcategorías con nombre, mostrarlas
    if (tieneSubcategoriasConNombre) {
        html += '<div class="help-subcategories">';
        
        categoria.subcategorias.forEach(subcategoria => {
            // Solo mostrar subcategorías que tengan nombre
            if (subcategoria.nombre && subcategoria.nombre.trim() !== '') {
                html += `
                    <button class="help-subcategory-btn" data-subcategory-id="${escapeHtml(subcategoria.id || '')}">
                        ${escapeHtml(subcategoria.nombre)}
                    </button>
                `;
            }
        });
        
        html += '</div>';

        container.innerHTML = html;

        // Agregar event listeners a las subcategorías
        const subcategoryButtons = container.querySelectorAll('.help-subcategory-btn');
        subcategoryButtons.forEach(btn => {
            btn.addEventListener('click', () => {
                const subcategoryId = btn.dataset.subcategoryId;
                // Buscar la subcategoría por id
                const subcategoria = categoria.subcategorias.find(sub => {
                    return (sub.id || '') === subcategoryId;
                });
                
                if (subcategoria) {
                    renderizarPreguntas(container, categoria, subcategoria);
                }
            });
        });
        return;
    }

    // Si llegamos aquí, no hay contenido
    html += `
        <div class="help-welcome">${escapeHtml(categoria.nombre)}</div>
        <div class="help-error">
            <p>Esta sección está en desarrollo. Próximamente tendrás acceso a contenido exclusivo.</p>
        </div>
    `;
    container.innerHTML = html;
}

// Renderizar preguntas de una subcategoría
function renderizarPreguntas(container, categoria, subcategoria) {
    if (!subcategoria.preguntas || subcategoria.preguntas.length === 0) {
        container.innerHTML = `
            <div class="help-breadcrumb">
                <button class="help-breadcrumb-back" onclick="volverAtras()">← Volver</button>
                <span class="help-breadcrumb-separator">/</span>
                <span class="help-breadcrumb-current">${escapeHtml(subcategoria.nombre)}</span>
            </div>
            <div class="help-error">
                <p>${t('ayuda.sinPreguntas')}</p>
            </div>
        `;
        return;
    }

    // Actualizar estado
    helpCurrentView = 'questions';
    helpCurrentCategory = categoria;
    helpCurrentSubcategory = subcategoria;

    let html = '';

    // Breadcrumb
    html += `
        <div class="help-breadcrumb">
            <button class="help-breadcrumb-back" onclick="volverAtras()">← Volver</button>
            <span class="help-breadcrumb-separator">/</span>
            <span class="help-breadcrumb-current">${escapeHtml(subcategoria.nombre)}</span>
        </div>
    `;

    // Título de la subcategoría
    html += `<div class="help-section-title">${escapeHtml(subcategoria.nombre)}</div>`;

    // Lista de preguntas con contenedor de respuesta individual
    subcategoria.preguntas.forEach(pregunta => {
        html += `
            <div class="help-question-wrapper">
                <button class="help-question-btn" data-pregunta-id="${escapeHtml(pregunta.id)}">
                    ${escapeHtml(pregunta.titulo)}
                </button>
                <div class="help-answer-container" id="answer-${escapeHtml(pregunta.id)}" style="display: none;"></div>
            </div>
        `;
    });

    container.innerHTML = html;

    // Agregar event listeners a las preguntas
    const questionButtons = container.querySelectorAll('.help-question-btn');
    questionButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const preguntaId = btn.dataset.preguntaId;
            const pregunta = subcategoria.preguntas.find(p => p.id === preguntaId);
            
            if (pregunta) {
                // Cerrar todas las respuestas abiertas
                document.querySelectorAll('.help-answer-container').forEach(container => {
                    container.style.display = 'none';
                    container.innerHTML = '';
                });
                
                // Remover clase active de todos los botones
                questionButtons.forEach(b => b.classList.remove('active'));
                
                // Activar este botón
                btn.classList.add('active');
                
                // Mostrar respuesta en el contenedor específico de esta pregunta
                const answerContainer = document.getElementById(`answer-${preguntaId}`);
                if (answerContainer) {
                    mostrarRespuestaEnContenedor(answerContainer, pregunta);
                    answerContainer.style.display = 'block';
                    
                    // Scroll suave hacia la respuesta
                    setTimeout(() => {
                        answerContainer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    }, 100);
                }
            }
        });
    });
}

// Mostrar la respuesta de una pregunta en un contenedor específico
function mostrarRespuestaEnContenedor(answerContainer, pregunta) {
    let html = '<div class="help-answer">';
    
    // Título de la pregunta
    html += `<div class="help-answer-title">${escapeHtml(pregunta.titulo)}</div>`;
    
    // Mensaje de la respuesta
    if (pregunta.mensaje) {
        html += `<div class="help-answer-text">${escapeHtml(pregunta.mensaje)}</div>`;
    }
    
    // Video (si existe)
    if (pregunta.video_url && pregunta.video_url !== 'ID_DE_YOUTUBE') {
        if (pregunta.tipo === 'youtube') {
            // Convertir URL de YouTube a formato embed
            const videoId = extraerYoutubeId(pregunta.video_url);
            if (videoId) {
                html += `
                    <iframe 
                        class="help-answer-video youtube" 
                        src="https://www.youtube.com/embed/${videoId}" 
                        frameborder="0" 
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" 
                        allowfullscreen>
                    </iframe>
                `;
            }
        } else if (pregunta.tipo === 'nativo') {
            // Video nativo
            html += `
                <video 
                    class="help-answer-video" 
                    src="${escapeHtml(pregunta.video_url)}" 
                    controls 
                    preload="metadata">
                    Tu navegador no soporta videos HTML5.
                </video>
            `;
        }
    }
    
    html += '</div>';

    answerContainer.innerHTML = html;
}

// Extraer ID de YouTube de una URL
function extraerYoutubeId(url) {
    if (!url) return null;
    
    // Patrones de URL de YouTube
    const patterns = [
        /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([^&\n?#]+)/,
        /youtube\.com\/watch\?.*v=([^&\n?#]+)/
    ];
    
    for (const pattern of patterns) {
        const match = url.match(pattern);
        if (match && match[1]) {
            return match[1];
        }
    }
    
    return null;
}

// Volver atrás en la navegación (función global para onclick)
window.volverAtras = function() {
    const container = document.getElementById('help-content');
    if (!container) return;

    // Determinar a dónde volver según la vista actual
    if (helpCurrentView === 'questions' && helpCurrentCategory) {
        // Si estamos en preguntas, volver a subcategorías
        renderizarSubcategorias(container, helpCurrentCategory);
    } else if (helpCurrentView === 'subcategories' && helpCurrentCategory) {
        // Si estamos en subcategorías, volver a categorías
        renderizarCategorias(container);
    } else {
        // Si estamos en categorías o no hay estado, volver a categorías
        renderizarCategorias(container);
    }
};

// Mostrar error con opción de reintentar
function mostrarErrorAyuda(container, mensaje) {
    container.innerHTML = `
        <div class="help-error">
            <p>${t('ayuda.error')}</p>
            <p style="font-size: 0.8vw; margin-top: 8px;">${escapeHtml(mensaje)}</p>
            <button id="btn-help-retry" class="help-retry-btn">
                ${t('ayuda.reintentar')}
            </button>
        </div>
    `;

    const btnRetry = document.getElementById('btn-help-retry');
    if (btnRetry) {
        btnRetry.addEventListener('click', cargarCentroAyuda);
    }
}
