import { useEffect, useRef, useState } from 'react';

import { approvalService } from '../../services/approvalService.js';

// 전자결재 어디서나 바로 쓰는 도장·서명 간편 등록 상자.
// 서명은 손가락/마우스로 그리고, 도장은 사진 파일을 고른다. 첫 등록이면 기본값으로 저장한다.
export default function CredentialQuickAdd({ existingCount = 0, onSaved, onCancel, compact = false }) {
  const canvasRef = useRef(null);
  const drawingRef = useRef(false);
  const drawnRef = useRef(false);
  const [type, setType] = useState('signature');
  const [file, setFile] = useState(null);
  const [makeDefault, setMakeDefault] = useState(existingCount === 0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  const resetCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#11172b';
    drawnRef.current = false;
  };
  useEffect(() => { if (type === 'signature') resetCanvas(); }, [type]);

  const point = (event) => {
    const canvas = canvasRef.current; const rect = canvas.getBoundingClientRect();
    const t = event.touches?.[0] ?? event;
    return { x: (t.clientX - rect.left) * (canvas.width / rect.width), y: (t.clientY - rect.top) * (canvas.height / rect.height) };
  };
  const start = (e) => { e.preventDefault(); drawingRef.current = true; const p = point(e); const ctx = canvasRef.current.getContext('2d'); ctx.beginPath(); ctx.moveTo(p.x, p.y); };
  const move = (e) => { if (!drawingRef.current) return; e.preventDefault(); const p = point(e); const ctx = canvasRef.current.getContext('2d'); ctx.lineTo(p.x, p.y); ctx.stroke(); drawnRef.current = true; };
  const stop = () => { drawingRef.current = false; };

  const canvasFile = () => new Promise((resolve) => canvasRef.current.toBlob((blob) => resolve(blob ? new File([blob], 'signature.png', { type: 'image/png' }) : null), 'image/png'));

  const save = async () => {
    setBusy(true); setStatus('');
    try {
      let upload = file;
      if (type === 'signature' && !upload) {
        if (!drawnRef.current) throw new Error('네모 칸 안에 서명을 그려 주세요.');
        upload = await canvasFile();
      }
      if (!upload) throw new Error('도장 사진 파일을 골라 주세요.');
      await createImageBitmap(upload);
      await approvalService.uploadCredential(upload, { type, label: type === 'stamp' ? '내 도장' : '내 서명', isDefault: makeDefault });
      const items = await approvalService.getCredentials();
      setFile(null); resetCanvas();
      onSaved?.(items);
    } catch (error) {
      setStatus(error?.message ?? '등록하지 못했습니다.');
    } finally { setBusy(false); }
  };

  return (
    <div className={`gw-cred-quick${compact ? ' is-compact' : ''}`}>
      <div className="gw-cred-quick-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={type === 'signature'} className={type === 'signature' ? 'is-on' : ''} onClick={() => { setType('signature'); setFile(null); }}>✍️ 서명 그리기</button>
        <button type="button" role="tab" aria-selected={type === 'stamp'} className={type === 'stamp' ? 'is-on' : ''} onClick={() => { setType('stamp'); setFile(null); }}>🔴 도장 사진</button>
      </div>
      {type === 'signature' ? (
        <>
          <canvas ref={canvasRef} width="520" height="200" className="gw-cred-quick-canvas" aria-label="서명 그리는 칸"
            onMouseDown={start} onMouseMove={move} onMouseUp={stop} onMouseLeave={stop}
            onTouchStart={start} onTouchMove={move} onTouchEnd={stop} />
          <div className="gw-cred-quick-row">
            <button type="button" className="gw-secondary-button" onClick={resetCanvas}>지우기</button>
            <label className="gw-cred-quick-file">또는 서명 이미지<input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
          </div>
        </>
      ) : (
        <label className="gw-cred-quick-drop">
          {file ? <img src={URL.createObjectURL(file)} alt="선택한 도장" /> : <span>도장 찍은 종이를 사진으로 찍거나 이미지 파일을 고르세요 (PNG·JPG)</span>}
          <input type="file" accept="image/png,image/jpeg,image/webp" capture="environment" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
      )}
      <div className="gw-cred-quick-row">
        <label className="gw-cred-quick-check"><input type="checkbox" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} /> 기본으로 사용</label>
        <span style={{ flex: 1 }} />
        {onCancel && <button type="button" className="gw-secondary-button" onClick={onCancel}>닫기</button>}
        <button type="button" className="gw-primary-button" disabled={busy} onClick={save}>{busy ? '저장 중…' : '등록'}</button>
      </div>
      {status && <p className="gw-form-status" role="status">{status}</p>}
    </div>
  );
}
