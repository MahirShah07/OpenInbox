import { useEffect, useRef, useState, type MouseEvent, type ReactNode, type TouchEvent } from 'react';
import { ImageUp, Link2, Pencil, RotateCw, RotateCcw, ZoomIn, ZoomOut, Trash2 } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/form';
import { Dialog } from './ui/overlay';
import { cn } from '../lib/utils';

interface ImageCropperModalProps {
  open: boolean;
  title?: string;
  shape?: 'circle' | 'rounded';
  initialUrl?: string;
  onClose: () => void;
  onSave: (dataUrl: string) => void;
}

export function ImageCropperModal({
  open,
  title = 'Upload Logo',
  shape = 'rounded',
  initialUrl,
  onClose,
  onSave,
}: ImageCropperModalProps) {
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const [loadedUrl, setLoadedUrl] = useState('');
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [pasteUrl, setPasteUrl] = useState('');
  const [error, setError] = useState('');
  const dragStart = useRef({ x: 0, y: 0, ox: 0, oy: 0 });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const loadSrc = (src: string, clearInput = false) => {
    setError('');
    setLoadedUrl(src);
    if (clearInput) setPasteUrl('');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      setImgEl(img);
      setZoom(1);
      setRotation(0);
      setOffset({ x: 0, y: 0 });
    };
    img.onerror = () => {
      if (/^https?:\/\//i.test(src)) {
        const plain = new Image();
        plain.onload = () => {
          setImgEl(plain);
          setZoom(1);
          setRotation(0);
          setOffset({ x: 0, y: 0 });
        };
        plain.onerror = () => setError('Could not load that image format or URL.');
        plain.src = src;
      } else {
        setError('Could not load that image format or URL.');
      }
    };
    img.src = src;
  };

  useEffect(() => {
    if (!open) return;
    setPasteUrl('');
    if (initialUrl) loadSrc(initialUrl);
    else {
      setImgEl(null);
      setLoadedUrl('');
    }
  }, [open, initialUrl]);

  const handleFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') loadSrc(reader.result);
    };
    reader.onerror = () => setError('Failed to read selected file.');
    reader.readAsDataURL(file);
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !imgEl) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const size = 280;
    canvas.width = size;
    canvas.height = size;
    ctx.clearRect(0, 0, size, size);

    const rad = (rotation * Math.PI) / 180;
    const swapped = rotation % 180 !== 0;
    const iw = swapped ? imgEl.naturalHeight : imgEl.naturalWidth;
    const ih = swapped ? imgEl.naturalWidth : imgEl.naturalHeight;
    const baseScale = Math.max(size / iw, size / ih);
    const scale = baseScale * zoom;

    ctx.save();
    ctx.translate(size / 2 + offset.x, size / 2 + offset.y);
    ctx.rotate(rad);
    ctx.scale(scale, scale);
    ctx.drawImage(imgEl, -imgEl.naturalWidth / 2, -imgEl.naturalHeight / 2);
    ctx.restore();
  }, [imgEl, zoom, rotation, offset]);

  const startDrag = (clientX: number, clientY: number) => {
    if (!imgEl) return;
    setDragging(true);
    dragStart.current = { x: clientX, y: clientY, ox: offset.x, oy: offset.y };
  };

  const moveDrag = (clientX: number, clientY: number) => {
    if (!dragging) return;
    setOffset({
      x: dragStart.current.ox + (clientX - dragStart.current.x),
      y: dragStart.current.oy + (clientY - dragStart.current.y),
    });
  };

  const exportCropped = () => {
    if (!imgEl) return;
    const out = document.createElement('canvas');
    const outSize = 256;
    out.width = outSize;
    out.height = outSize;
    const ctx = out.getContext('2d');
    if (!ctx) return;

    const ratio = outSize / 280;
    const rad = (rotation * Math.PI) / 180;
    const swapped = rotation % 180 !== 0;
    const iw = swapped ? imgEl.naturalHeight : imgEl.naturalWidth;
    const ih = swapped ? imgEl.naturalWidth : imgEl.naturalHeight;
    const baseScale = Math.max(280 / iw, 280 / ih);
    const scale = baseScale * zoom * ratio;

    ctx.save();
    ctx.translate(outSize / 2 + offset.x * ratio, outSize / 2 + offset.y * ratio);
    ctx.rotate(rad);
    ctx.scale(scale, scale);
    ctx.drawImage(imgEl, -imgEl.naturalWidth / 2, -imgEl.naturalHeight / 2);
    ctx.restore();

    try {
      let dataUrl = out.toDataURL('image/webp', 0.9);
      if (!dataUrl.startsWith('data:image/webp')) {
        dataUrl = out.toDataURL('image/png');
      }
      onSave(dataUrl);
    } catch {
      if (loadedUrl) onSave(loadedUrl);
      else setError('Could not export image.');
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          {initialUrl && (
            <Button
              variant="ghost"
              icon={<Trash2 className="h-4 w-4" />}
              onClick={() => {
                onSave('');
                onClose();
              }}
            >
              Remove
            </Button>
          )}
          <div className="flex-1" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!imgEl} onClick={exportCropped}>
            Apply
          </Button>
        </>
      }
    >
      <div className="flex flex-col items-center gap-4">
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f) handleFile(f);
          }}
          className="relative grid h-[280px] w-[280px] place-items-center overflow-hidden rounded-2xl border border-border bg-surface-2 shadow-inner select-none"
        >
          {imgEl ? (
            <>
              <canvas
                ref={canvasRef}
                onMouseDown={(e: MouseEvent) => startDrag(e.clientX, e.clientY)}
                onMouseMove={(e: MouseEvent) => moveDrag(e.clientX, e.clientY)}
                onMouseUp={() => setDragging(false)}
                onMouseLeave={() => setDragging(false)}
                onTouchStart={(e: TouchEvent) => e.touches[0] && startDrag(e.touches[0].clientX, e.touches[0].clientY)}
                onTouchMove={(e: TouchEvent) => e.touches[0] && moveDrag(e.touches[0].clientX, e.touches[0].clientY)}
                onTouchEnd={() => setDragging(false)}
                className={cn('h-full w-full', dragging ? 'cursor-grabbing' : 'cursor-grab')}
              />
              <div
                className={cn(
                  'pointer-events-none absolute inset-0 ring-[100px] ring-black/45',
                  shape === 'circle' ? 'rounded-full' : 'rounded-3xl',
                )}
              />
            </>
          ) : (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="flex flex-col items-center gap-2 p-6 text-center text-muted transition-colors hover:text-fg"
            >
              <span className="grid h-12 w-12 place-items-center rounded-2xl bg-surface shadow-card">
                <ImageUp className="h-6 w-6 text-primary-text" />
              </span>
              <span className="text-[13px] font-medium text-fg">Choose or drop an image</span>
              <span className="text-[11.5px] text-faint">PNG, JPG, WebP, SVG, GIF, AVIF</span>
            </button>
          )}
        </div>

        {error && <div className="text-xs text-danger">{error}</div>}

        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleFile(f);
            e.target.value = '';
          }}
        />

        <div className="flex w-full items-center gap-3 px-1">
          <ZoomOut className="h-4 w-4 shrink-0 text-faint" />
          <input
            type="range"
            min={1}
            max={3}
            step={0.05}
            value={zoom}
            disabled={!imgEl}
            onChange={(e) => setZoom(Number(e.target.value))}
            aria-label="Zoom"
            className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-surface-3 accent-primary"
          />
          <ZoomIn className="h-4 w-4 shrink-0 text-faint" />
        </div>

        <div className="flex w-full items-center gap-2">
          <div className="relative flex-1">
            <Link2 className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
            <Input
              value={pasteUrl}
              onChange={(e) => setPasteUrl(e.target.value)}
              onPaste={(e) => {
                const text = e.clipboardData.getData('text').trim();
                if (/^(https?:\/\/|data:image\/)/i.test(text)) {
                  e.preventDefault();
                  loadSrc(text, true);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && pasteUrl.trim()) {
                  e.preventDefault();
                  loadSrc(pasteUrl.trim(), true);
                }
              }}
              placeholder="Or paste image URL (https://...)"
              className="pl-8 text-xs"
            />
          </div>
          <Button
            size="sm"
            disabled={!pasteUrl.trim()}
            onClick={() => {
              const u = pasteUrl.trim();
              if (u) loadSrc(u, true);
            }}
          >
            Use link
          </Button>
        </div>

        <div className="flex w-full items-center justify-between gap-2">
          <Button size="sm" icon={<ImageUp className="h-3.5 w-3.5" />} onClick={() => fileRef.current?.click()}>
            {imgEl ? 'Change image' : 'Select file'}
          </Button>
          {imgEl && (
            <div className="flex items-center gap-1.5">
              <Button size="sm" variant="ghost" icon={<RotateCw className="h-3.5 w-3.5" />} onClick={() => setRotation((r) => (r + 90) % 360)}>
                Rotate
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<RotateCcw className="h-3.5 w-3.5" />}
                onClick={() => {
                  setZoom(1);
                  setRotation(0);
                  setOffset({ x: 0, y: 0 });
                }}
              >
                Reset
              </Button>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}

export function HoverLogoPicker({
  value,
  fallback,
  title = 'Upload Logo',
  shape = 'rounded',
  sizeClass = 'h-9 w-9',
  onSave,
}: {
  value?: string | null;
  fallback: ReactNode;
  title?: string;
  shape?: 'circle' | 'rounded';
  sizeClass?: string;
  onSave: (url: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        title={title}
        aria-label={title}
        className={cn(
          'group relative grid shrink-0 place-items-center overflow-hidden border border-border bg-surface-2 transition-transform hover:scale-105',
          shape === 'circle' ? 'rounded-full' : 'rounded-lg',
          sizeClass,
        )}
      >
        {value ? <img src={value} alt="" className="h-full w-full object-cover" /> : fallback}
        <span className="absolute inset-0 grid place-items-center bg-black/55 text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100">
          <Pencil className="h-3.5 w-3.5" />
        </span>
      </button>
      <ImageCropperModal
        open={open}
        title={title}
        shape={shape}
        initialUrl={value ?? ''}
        onClose={() => setOpen(false)}
        onSave={(url) => {
          onSave(url);
          setOpen(false);
        }}
      />
    </>
  );
}
