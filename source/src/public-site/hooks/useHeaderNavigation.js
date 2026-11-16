import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export default function useHeaderNavigation() {
  const [isScrolled, setIsScrolled] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const menuButtonRef = useRef(null);
  const mobileNavigationRef = useRef(null);
  const menuOpenRef = useRef(false);
  const returnFocusRef = useRef(false);

  const closeMenu = useCallback((returnFocus = false) => {
    if (!menuOpenRef.current) return;

    menuOpenRef.current = false;
    returnFocusRef.current = returnFocus;
    setIsMenuOpen(false);
  }, []);

  const openMenu = useCallback(() => {
    if (menuOpenRef.current) return;

    menuOpenRef.current = true;
    returnFocusRef.current = false;
    setIsMenuOpen(true);
  }, []);

  const toggleMenu = useCallback(() => {
    if (menuOpenRef.current) closeMenu();
    else openMenu();
  }, [closeMenu, openMenu]);

  useEffect(() => {
    const header = menuButtonRef.current?.closest('.site-header');
    let lastY = window.scrollY;

    // 좁은 화면에서 고정 헤더가 본문 위를 덮어 글자가 잘려 보이는 것을 막는다(CSS 가 좁은 화면에서만 실제로 숨긴다).
    //  - 맨 위(TOP 이내): 헤더를 보인다. 첫 화면은 헤더 아래에서 시작하도록 여백이 있어 글자를 가리지 않는다.
    //  - 아래로 내릴 때: 접는다.
    //  - 위로 올릴 때: SHOW_AFTER 보다 아래쪽에서만 다시 편다. 맨 위 근처를 지나는 동안 헤더가 먼저 나와
    //    첫 화면 제목을 덮는 일이 없도록, 그 구간에서는 접힌 채로 두었다가 맨 위에 닿으면 나온다.
    const TOP = 8;
    const SHOW_AFTER = 240;
    const updateHeader = () => {
      const y = window.scrollY;
      setIsScrolled(y > 20);
      if (!header || menuOpenRef.current) return;
      if (y <= TOP) {
        header.classList.remove('header-hidden');
        lastY = y;
      } else if (Math.abs(y - lastY) > 6) {
        header.classList.toggle('header-hidden', y > lastY || y <= SHOW_AFTER);
        lastY = y;
      }
    };
    const showHeader = () => header?.classList.remove('header-hidden'); // 키보드 Tab 으로 헤더에 들어오면 펴 준다

    updateHeader();
    window.addEventListener('scroll', updateHeader, { passive: true });
    header?.addEventListener('focusin', showHeader);

    return () => {
      window.removeEventListener('scroll', updateHeader);
      header?.removeEventListener('focusin', showHeader);
      header?.classList.remove('header-hidden');
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') closeMenu(true);
    };
    const handleResize = () => {
      if (window.innerWidth > 900) closeMenu();
    };

    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
    };
  }, [closeMenu]);

  useLayoutEffect(() => {
    const header = menuButtonRef.current?.closest('.site-header');
    header?.classList.toggle('scrolled', isScrolled);
  }, [isScrolled]);

  useLayoutEffect(() => {
    const header = menuButtonRef.current?.closest('.site-header');

    header?.classList.toggle('menu-active', isMenuOpen);
    if (isMenuOpen) header?.classList.remove('header-hidden');
    document.body.classList.toggle('menu-open', isMenuOpen);

    if (isMenuOpen) {
      mobileNavigationRef.current?.querySelector('a')?.focus();
    } else if (returnFocusRef.current) {
      returnFocusRef.current = false;
      menuButtonRef.current?.focus();
    }
  }, [isMenuOpen]);

  useEffect(() => () => {
    const header = menuButtonRef.current?.closest('.site-header');
    header?.classList.remove('scrolled', 'menu-active');
    document.body.classList.remove('menu-open');
  }, []);

  return {
    closeMenu,
    isMenuOpen,
    menuButtonRef,
    mobileNavigationRef,
    toggleMenu,
  };
}
