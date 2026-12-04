import { Component, Suspense, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { isChunkLoadError, reloadOnce } from '../chunkReload';
import { ErrorPage } from '../pages/Simple';

/**
 * หน้าแยก chunk (PLAN §11 ข้อ 4, src/lazyPages.ts): ระหว่างโหลด chunk แสดง `fallback` (shell/Skeleton)
 * · โหลด chunk ไม่สำเร็จ (มักเป็นหลัง deploy ใหม่) → reload อัตโนมัติ 1 ครั้ง (chunkReload) ระหว่างนั้นคงโครงหน้าไว้
 * · ยังล้ม หรือ error อื่น → ErrorPage ปุ่มโหลดใหม่ ไม่ใช่จอว่าง · เปลี่ยนหน้า (pathname) → ล้าง error ให้หน้าใหม่แสดงได้
 */
export function PageBoundary({
  fallback,
  children,
  reload,
}: {
  fallback: ReactNode;
  children: ReactNode;
  /** test เท่านั้น — ค่าเริ่ม window.location.reload */
  reload?: () => void;
}) {
  const { pathname } = useLocation();
  return (
    <ResettableBoundary resetKey={pathname} fallback={fallback} reload={reload}>
      <Suspense fallback={fallback}>{children}</Suspense>
    </ResettableBoundary>
  );
}

type Props = { resetKey: string; fallback: ReactNode; reload?: () => void; children: ReactNode };
type State = { err: Error | null; chunk: boolean; gaveUp: boolean; key: string };

class ResettableBoundary extends Component<Props, State> {
  state: State = { err: null, chunk: false, gaveUp: false, key: this.props.resetKey };

  static getDerivedStateFromError(err: Error): Partial<State> {
    return { err, chunk: isChunkLoadError(err), gaveUp: false };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey !== state.key
      ? { err: null, chunk: false, gaveUp: false, key: props.resetKey }
      : null;
  }

  componentDidCatch(err: Error) {
    // chunk ล้ม: reload 1 ครั้ง (ระหว่างรอคงโครงหน้า) · เพิ่ง reload ไปแล้ว/ใช้ sessionStorage ไม่ได้ → ErrorPage
    if (isChunkLoadError(err) && !reloadOnce(this.props.reload)) this.setState({ gaveUp: true });
  }

  render() {
    const { err, chunk, gaveUp } = this.state;
    if (!err) return this.props.children;
    return chunk && !gaveUp ? this.props.fallback : <ErrorPage />;
  }
}
