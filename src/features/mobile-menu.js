import { mobile } from '../core/mobile.js';
import { getLang, t } from '../i18n.js';
import { playSound, zoomInSound, zoomOutSound } from './audio-controls.js';
import { showIframe, hideIframe } from './iframe-display.js';

export function initMobileMenu(items) {
    const menu = document.createElement('nav');
    menu.id = 'mobile-menu';
    document.body.appendChild(menu);
    let section = null;
    let page = null;

    function button(text, action) {
        const el = document.createElement('button');
        el.type = 'button';
        el.textContent = text;
        el.addEventListener('click', action);
        menu.appendChild(el);
    }

    function back() {
        playSound(zoomOutSound);
        if (page) {
            hideIframe();
            page = null;
        } else {
            section = null;
        }
        render();
    }

    function render() {
        menu.replaceChildren();
        menu.hidden = !mobile.matches;
        if (menu.hidden) return;
        menu.classList.toggle('page-open', !!page);
        if (page) {
            button(t('closeButton'), back);
            return;
        }

        const heading = document.createElement('h1');
        heading.textContent = section ? t(section._labelKey) : t('pageTitle');
        menu.appendChild(heading);
        for (const item of section ? section.subItems : items) {
            if (item.desktopOnly || (item.langOnly && item.langOnly !== getLang())) continue;
            button(t(item._titleKey || item._labelKey), () => {
                playSound(zoomInSound);
                if (item.subItems) section = item;
                else {
                    page = item;
                    showIframe(item.url);
                }
                render();
            });
        }
        if (section) button(t('back'), back);
        menu.scrollTop = 0;
    }

    mobile.addEventListener('change', () => {
        if (page) hideIframe();
        page = section = null;
        render();
    });
    window.addEventListener('langchange', () => {
        if (page?.langOnly && page.langOnly !== getLang()) {
            hideIframe();
            page = null;
        }
        render();
    });
    render();
}
