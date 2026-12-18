import React, { useMemo, useRef, useState, useEffect } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { OrbitControls, Grid, Text, Sphere, Billboard, Bounds, useBounds, Line } from '@react-three/drei';
import { ZoomIn, ZoomOut, Focus } from 'lucide-react';
import RobotArm from './RobotArm';
import CustomModelViewer from './CustomModelViewer';
import Quantos from './Quantos';
import { BALANCE_WAYPOINTS, setDoors } from '../../lib/quantos';
import type { BalanceDoor, QuantosDoors } from '../../lib/quantos';
import type { ParsedLocation, GridConfig, URModel, MoveSequenceItem, CustomModel } from '../../types';
import { MAX_ROWS, lastColWell, lastRowWell, trayProblem, traySteps, wellPosition } from '../../lib/tray';

const fieldStyle: React.CSSProperties = { width: '100%', boxSizing: 'border-box', background: '#1e293b', border: '1px solid #334155', color: 'white', padding: '4px 6px', borderRadius: '4px', fontSize: '0.8rem' };
const fieldLabel: React.CSSProperties = { fontSize: '0.7rem', color: '#94a3b8' };
const fieldBox: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: '4px' };
const mm = (v: number[]) => (Math.hypot(v[0], v[1], v[2]) * 1000).toFixed(1);
const doorButton: React.CSSProperties = { background: 'var(--card-bg)', border: '1px solid var(--panel-border)', color: 'var(--text-main)', borderRadius: '4px', padding: '2px 8px', fontSize: '0.75rem', cursor: 'pointer' };
const smallNumber: React.CSSProperties = { width: '52px', padding: '2px 4px', background: 'var(--card-bg)', border: '1px solid var(--panel-border)', color: 'var(--text-main)', borderRadius: '4px', fontSize: '0.75rem' };

interface VisualizerProps {
  locations: ParsedLocation[];
  sequence: MoveSequenceItem[];
  showPath: boolean;
  gridConfigs: Record<string, GridConfig>;
  selectedLocation: string | null;
  selectedLocationData: ParsedLocation | null;
  selectedModel: URModel;
  customModels?: CustomModel[];
  onSelectLocation: (name: string | null) => void;
  onConfigChange: <K extends keyof GridConfig>(locName: string, field: K, value: GridConfig[K]) => void;
}

const BoundsController = () => {
  const bounds = useBounds();
  useEffect(() => {
    const handleRefit = () => bounds.refresh().fit();
    window.addEventListener('refit-camera', handleRefit);
    return () => window.removeEventListener('refit-camera', handleRefit);
  }, [bounds]);
  return null;
};

// Looks at the balance from beside the arm's way in (so the arm does not block it), a little above.
const BalanceFocus = ({ seat }: { seat: [number, number, number] }) => {
  const camera = useThree(s => s.camera);
  const controls = useThree(s => s.controls) as any;
  useEffect(() => {
    const focus = () => {
      if (!controls) return;
      const [x, y, z] = seat; // the arm's base frame
      const d = Math.hypot(x, y) || 1;
      const [ux, uy] = [x / d, y / d]; // from the arm's base toward the balance
      const [cx, cy] = [x - 0.4 * ux + 0.75 * uy, y - 0.4 * uy - 0.75 * ux];
      controls.target.set(x, z - 0.1, -y);
      camera.position.set(cx, z + 0.3, -cy);
      controls.update();
    };
    window.addEventListener('focus-balance', focus);
    return () => window.removeEventListener('focus-balance', focus);
  }, [camera, controls, seat]);
  return null;
};

const CoordinateVisualizer: React.FC<VisualizerProps> = ({ locations, sequence, showPath, gridConfigs, selectedLocation, selectedLocationData, selectedModel, customModels = [], onSelectLocation, onConfigChange }) => {
  const controlsRef = useRef<any>(null);
  const [activeSegment, setActiveSegment] = useState<number | null>(null);
  const [doors, setDoorState] = useState<QuantosDoors>({ front: false, side: false });
  const [panDropMm, setPanDropMm] = useState(0); // how far the pan sits below the waypoint
  const [balanceTurnDeg, setBalanceTurnDeg] = useState(90); // its left side door faces the arm
  const [quantosError, setQuantosError] = useState<string | null>(null);
  const changeDoors = (door: BalanceDoor, open: boolean) => setDoorState(d => setDoors(d, door, open));

  const handleZoom = (direction: 'in' | 'out') => {
    if (controlsRef.current) {
      const zoomAmount = direction === 'in' ? 0.8 : 1.2;
      controlsRef.current.target.multiplyScalar(zoomAmount);
      controlsRef.current.object.position.multiplyScalar(zoomAmount);
      controlsRef.current.update();
    }
  };

  const handleRefit = () => {
    window.dispatchEvent(new Event('refit-camera'));
  };

  const points = useMemo(() => {
    return locations.map(loc => {
      if (loc.type !== 'p') return null;
      
      const cleanStr = loc.coordinates.replace('[', '').replace(']', '');
      const parts = cleanStr.split(',').map(p => parseFloat(p.trim()));
      
      if (parts.length >= 3 && !parts.slice(0,3).some(isNaN)) {
        return {
          name: loc.name,
          x: parts[0],
          y: parts[1],
          z: parts[2],
          config: gridConfigs[loc.name]
        };
      }
      return null;
    }).filter((p): p is {name: string, x: number, y: number, z: number, config: GridConfig} => p !== null);
  }, [locations, gridConfigs]);

  const sequenceSegments = useMemo(() => {
    const segments: { start: [number, number, number], end: [number, number, number], moveType: string, index: number }[] = [];
    const validPoints: { pt: [number, number, number], item: MoveSequenceItem }[] = [];
    
    sequence.forEach(item => {
      let loc = locations.find(l => l.name === item.target);
      if (!loc && item.target.endsWith('_q')) {
        loc = locations.find(l => l.name === item.target.replace(/_q$/, '_p'));
      }
      if (loc && loc.type === 'p') {
        const parts = loc.coordinates.replace('[', '').replace(']', '').split(',').map(n => parseFloat(n.trim()));
        if (parts.length >= 3 && !parts.slice(0,3).some(isNaN)) {
          validPoints.push({ pt: [parts[0], parts[2], -parts[1]], item });
        }
      }
    });

    for (let i = 0; i < validPoints.length - 1; i++) {
      segments.push({
        start: validPoints[i].pt,
        end: validPoints[i+1].pt,
        moveType: validPoints[i+1].item.moveType,
        index: i
      });
    }
    return segments;
  }, [sequence, locations]);

  const center = useMemo(() => {
    if (points.length === 0) return [0, 0, 0] as [number, number, number];
    let cx = 0, cy = 0, cz = 0;
    points.forEach(p => { cx += p.x; cy += p.y; cz += p.z; });
    return [cx / points.length, cy / points.length, cz / points.length] as [number, number, number];
  }, [points]);

  const selectedPoint = useMemo(() => points.find(p => p.name === selectedLocation), [points, selectedLocation]);

  // The balance stands where the LLE script puts a holder or vial on its pan.
  const balancePoint = useMemo(() => {
    for (const name of BALANCE_WAYPOINTS) {
      const p = points.find(pt => pt.name === name);
      if (p) return p;
    }
    return null;
  }, [points]);

  if (points.length === 0) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#64748b' }}>
        <p>No Cartesian points to display.</p>
      </div>
    );
  }

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <Canvas camera={{ position: [center[0] + 1, center[1] + 1, center[2] + 1], fov: 50 }}>
      <ambientLight intensity={0.5} />
      <directionalLight position={[5, 5, 5]} intensity={1} />
      
      <OrbitControls ref={controlsRef} target={center} makeDefault />
      
      <Grid 
        position={[0, 0, 0]} 
        args={[4, 4]} 
        cellSize={0.1} 
        cellThickness={1} 
        cellColor="#3b82f6" 
        sectionSize={1}
        sectionThickness={1.5}
        sectionColor="#1e293b"
        fadeDistance={4}
        fadeStrength={1}
      />
      <axesHelper args={[1]} />
      
      <RobotArm model={selectedModel} position={[0, 0, 0]} targetLocation={selectedLocationData} />
      {customModels.map(model => (
        <CustomModelViewer key={model.id} model={model} />
      ))}
      {balancePoint && (
        <>
          <Quantos
            seat={[balancePoint.x, balancePoint.y, balancePoint.z - panDropMm / 1000]}
            yaw={balanceTurnDeg * Math.PI / 180}
            doors={doors}
            onError={(e) => setQuantosError(e.message)}
          />
          <BalanceFocus seat={[balancePoint.x, balancePoint.y, balancePoint.z]} />
        </>
      )}

      <Bounds fit clip observe margin={1.2}>
        <BoundsController />

      {showPath && sequenceSegments.map((segment, idx) => {
        const isSelected = activeSegment === segment.index;
        const color = isSelected ? "#f97316" : "#ffffff";
        const opacity = isSelected ? 1 : 0.4;
        
        const midX = (segment.start[0] + segment.end[0]) / 2;
        const midY = (segment.start[1] + segment.end[1]) / 2;
        const midZ = (segment.start[2] + segment.end[2]) / 2;

        return (
          <group key={`seg-${idx}`}>
            {/* Visual Line */}
            <Line 
              points={[segment.start, segment.end]} 
              color={color} 
              lineWidth={isSelected ? 3 : 1.5} 
              dashed={true} 
              dashSize={0.015} 
              gapSize={0.015}
              transparent
              opacity={opacity}
            />
            
            {/* Invisible Fat Line for Interaction */}
            <Line 
              points={[segment.start, segment.end]} 
              color="white"
              lineWidth={20} // Fat hit area 
              transparent
              opacity={0} // Invisible
              onClick={(e) => {
                e.stopPropagation();
                setActiveSegment(isSelected ? null : segment.index);
              }}
              onPointerOver={(e) => {
                e.stopPropagation();
                document.body.style.cursor = 'pointer';
              }}
              onPointerOut={() => {
                document.body.style.cursor = 'auto';
              }}
            />

            <Text
              position={[midX, midY + 0.015, midZ]}
              fontSize={0.015}
              color={color}
              anchorX="center"
              anchorY="middle"
              fillOpacity={opacity}
            >
              {segment.moveType}
            </Text>
          </group>
        );
      })}

      {points.map((p, idx) => {
        const pName = selectedLocation?.endsWith('_q') ? selectedLocation.replace(/_q$/, '_p') : selectedLocation;
        const isSelected = selectedLocation === p.name || pName === p.name;
        const mainColor = isSelected ? "#f59e0b" : "#3b82f6";
        
        // Generate Tray Array if configured
        const isTray = p.config?.isGrid;
        const traySpheres = [];
        
        if (isTray) {
          const steps = traySteps([p.x, p.y, p.z], p.config, locations);
          for (let row = 0; row < p.config.rows; row++) {
            for (let col = 0; col < p.config.cols; col++) {
              if (row === 0 && col === 0) continue; // Skip origin, we draw it below

              const [tx, ty, tz] = wellPosition([p.x, p.y, p.z], steps, row, col);

              traySpheres.push(
                <Sphere 
                  key={`${p.name}-${col}-${row}`} 
                  position={[tx, tz, -ty]} 
                  args={[0.008, 16, 16]}
                  onClick={(e) => { e.stopPropagation(); onSelectLocation(p.name); }}
                >
                  <meshStandardMaterial color={mainColor} transparent opacity={0.6} />
                </Sphere>
              );
            }
          }
        }

        const originPos = [p.x, p.z, -p.y] as [number, number, number];
        
        return (
          <group key={idx}>
            {/* Origin Sphere */}
            <Sphere 
              position={originPos} 
              args={[0.015, 16, 16]}
              onClick={(e) => { e.stopPropagation(); onSelectLocation(p.name); }}
              onPointerOver={() => { document.body.style.cursor = 'pointer'; }}
              onPointerOut={() => { document.body.style.cursor = 'auto'; }}
            >
              <meshStandardMaterial color={mainColor} emissive={mainColor} emissiveIntensity={0.5} toneMapped={false} />
            </Sphere>
            
            {/* Label */}
            <Billboard position={[originPos[0], originPos[1] + 0.03, originPos[2]]}>
              <Text
                fontSize={0.03}
                color={isSelected ? "#fcd34d" : "#f8fafc"}
                anchorX="center"
                anchorY="middle"
                outlineWidth={0.002}
                outlineColor="#000000"
              >
                {p.name.replace(/_p$/, '')} {isTray ? `(Tray ${p.config.cols}x${p.config.rows})` : ''}
              </Text>
            </Billboard>
            
            {/* Tray Points */}
            {traySpheres}
          </group>
        );
      })}
      </Bounds>
      </Canvas>
      
      {/* Quantos doors, as the LLE deck's open_balance_door / close_balance_door(door=...) */}
      {balancePoint && (
        <div style={{ position: 'absolute', top: '56px', left: '10px', zIndex: 10, background: 'var(--overlay-bg)', border: '1px solid var(--panel-border)', borderRadius: '8px', padding: '8px 12px', color: 'var(--text-main)', fontSize: '0.8rem', display: 'grid', gridTemplateColumns: 'auto auto auto auto', gap: '6px', alignItems: 'center' }}>
          <strong style={{ gridColumn: 'span 3' }} title={`Pan under ${balancePoint.name.replace(/_p$/, '')}`}>
            Quantos <span style={{ fontWeight: 'normal', color: 'var(--text-muted)' }}>· front {doors.front ? 'open' : 'closed'} · side {doors.side ? 'open' : 'closed'}</span>
          </strong>
          <button onClick={() => window.dispatchEvent(new Event('focus-balance'))} style={doorButton} title="Point the camera at the balance">
            View
          </button>
          {quantosError ? (
            <span style={{ gridColumn: 'span 4', color: '#fbbf24' }} title={quantosError}>Model not found: run node scripts/fetch-quantos.mjs</span>
          ) : ([true, false] as const).map(open => (
            <React.Fragment key={String(open)}>
              <span style={{ color: 'var(--text-muted)' }}>{open ? 'Open' : 'Close'}</span>
              {(['front', 'side', 'all'] as const).map(door => {
                const already = door === 'all' ? doors.front === open && doors.side === open : doors[door] === open;
                return (
                  <button key={door} disabled={already} onClick={() => changeDoors(door, open)} style={{ ...doorButton, opacity: already ? 0.4 : 1, cursor: already ? 'default' : 'pointer' }}>
                    {door}
                  </button>
                );
              })}
            </React.Fragment>
          ))}
          <label style={{ gridColumn: 'span 4', display: 'flex', gap: '6px', alignItems: 'center', color: 'var(--text-muted)' }} title="The waypoint is the gripper's fingertip, so the pan is lower by however high the fingers hold the holder or vial">
            Pan <input type="number" step="5" value={panDropMm} onChange={e => setPanDropMm(parseFloat(e.target.value) || 0)} style={smallNumber} /> mm below
            <span style={{ marginLeft: '4px' }}>Turn</span> <input type="number" step="90" value={balanceTurnDeg} onChange={e => setBalanceTurnDeg(parseFloat(e.target.value) || 0)} style={smallNumber} />°
          </label>
          <span style={{ gridColumn: 'span 4', color: 'var(--text-muted)', fontSize: '0.7rem' }}>
            Model: <a href="https://huggingface.co/datasets/MBZUAI/ChemLab-Assets" target="_blank" rel="noreferrer" style={{ color: 'inherit' }}>ChemLab-Assets</a>, Song et al. (MBZUAI),{' '}
            <a href="https://creativecommons.org/licenses/by-nc/4.0/" target="_blank" rel="noreferrer" style={{ color: 'inherit' }}>CC BY-NC 4.0</a>
          </span>
        </div>
      )}

      {/* Absolute overlay outside of Canvas */}
      {selectedPoint && (
        <div style={{
          position: 'absolute',
          top: '16px',
          right: '16px',
          background: 'rgba(15, 23, 42, 0.9)',
          backdropFilter: 'blur(8px)',
          border: '1px solid #334155',
          borderRadius: '8px',
          padding: '16px',
          color: 'white',
          width: '280px',
          boxShadow: '0 10px 25px rgba(0,0,0,0.5)',
          zIndex: 10
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
            <h3 style={{ margin: 0, fontSize: '0.9rem', color: '#fcd34d' }}>{selectedPoint.name.replace(/_p$/, '')}</h3>
            <button 
              onClick={(e) => { e.stopPropagation(); onSelectLocation(null); }}
              style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: '0 4px', fontSize: '1.2rem' }}
            >
              &times;
            </button>
          </div>
          
          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.85rem', cursor: 'pointer', marginBottom: selectedPoint.config?.isGrid ? '12px' : '0' }}>
            <input 
              type="checkbox" 
              checked={selectedPoint.config?.isGrid || false}
              onChange={(e) => onConfigChange(selectedPoint.name, 'isGrid', e.target.checked)}
            />
            Convert to Tray Array
          </label>
          
          {selectedPoint.config?.isGrid && (() => {
            const config = selectedPoint.config;
            const corners = config.mode === 'corners';
            const problem = trayProblem(config, locations);
            const steps = traySteps([selectedPoint.x, selectedPoint.y, selectedPoint.z], config, locations);
            const others = locations.filter(l => l.type === 'p' && l.name !== selectedPoint.name);
            const cornerSelect = (field: 'rowEnd' | 'colEnd', well: string) => (
              <div style={{ ...fieldBox, gridColumn: 'span 2' }}>
                <label style={fieldLabel}>Taught point of well {well}</label>
                <select value={config[field] ?? ''} onChange={(e) => onConfigChange(selectedPoint.name, field, e.target.value || undefined)} style={fieldStyle}>
                  <option value="">Choose…</option>
                  {others.map(l => <option key={l.name} value={l.name}>{l.name.replace(/_p$/, '')}</option>)}
                </select>
              </div>
            );
            return (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <div style={fieldBox}>
                  <label style={fieldLabel}>{corners ? 'Columns (1, 2…)' : 'Cols (X)'}</label>
                  <input type="number" min={1} value={config.cols} onChange={(e) => onConfigChange(selectedPoint.name, 'cols', parseInt(e.target.value) || 0)} style={fieldStyle} />
                </div>
                <div style={fieldBox}>
                  <label style={fieldLabel}>{corners ? 'Rows (A, B…)' : 'Rows (Y)'}</label>
                  <input type="number" min={1} max={MAX_ROWS} value={config.rows} onChange={(e) => onConfigChange(selectedPoint.name, 'rows', parseInt(e.target.value) || 0)} style={fieldStyle} />
                </div>
                <div style={{ ...fieldBox, gridColumn: 'span 2' }}>
                  <label style={fieldLabel}>Well spacing from</label>
                  <select value={corners ? 'corners' : 'spacing'} onChange={(e) => onConfigChange(selectedPoint.name, 'mode', e.target.value as 'spacing' | 'corners')} style={fieldStyle}>
                    <option value="corners">Taught corners (follows a tray at an angle)</option>
                    <option value="spacing">dX / dY along the base axes</option>
                  </select>
                </div>
                {corners ? (
                  <>
                    {config.cols > 1 && cornerSelect('rowEnd', lastColWell(config.cols))}
                    {config.rows > 1 && cornerSelect('colEnd', lastRowWell(config.rows))}
                  </>
                ) : (
                  <>
                    <div style={fieldBox}>
                      <label style={fieldLabel}>dX (m)</label>
                      <input type="number" step="0.001" value={config.dx} onChange={(e) => onConfigChange(selectedPoint.name, 'dx', parseFloat(e.target.value) || 0)} style={fieldStyle} />
                    </div>
                    <div style={fieldBox}>
                      <label style={fieldLabel}>dY (m)</label>
                      <input type="number" step="0.001" value={config.dy} onChange={(e) => onConfigChange(selectedPoint.name, 'dy', parseFloat(e.target.value) || 0)} style={fieldStyle} />
                    </div>
                  </>
                )}
                <div style={{ gridColumn: 'span 2', fontSize: '0.75rem', color: problem ? '#fbbf24' : '#94a3b8' }}>
                  {problem ?? `Wells ${mm(steps.colStep)} mm apart along a row, ${mm(steps.rowStep)} mm between rows`}
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Camera Controls Toolbar */}
      <div style={{
        position: 'absolute',
        bottom: '16px',
        right: '16px',
        background: 'rgba(15, 23, 42, 0.9)',
        backdropFilter: 'blur(8px)',
        border: '1px solid #334155',
        borderRadius: '8px',
        padding: '8px',
        display: 'flex',
        gap: '8px',
        boxShadow: '0 10px 25px rgba(0,0,0,0.5)',
        zIndex: 10
      }}>
        <button 
          onClick={() => handleZoom('in')}
          style={{ background: '#1e293b', border: '1px solid #334155', color: 'white', borderRadius: '4px', padding: '6px', cursor: 'pointer', display: 'flex' }}
          title="Zoom In"
        >
          <ZoomIn size={18} />
        </button>
        <button 
          onClick={() => handleZoom('out')}
          style={{ background: '#1e293b', border: '1px solid #334155', color: 'white', borderRadius: '4px', padding: '6px', cursor: 'pointer', display: 'flex' }}
          title="Zoom Out"
        >
          <ZoomOut size={18} />
        </button>
        <div style={{ width: '1px', background: '#334155', margin: '0 4px' }} />
        <button 
          onClick={handleRefit}
          style={{ background: '#3b82f6', border: 'none', color: 'white', borderRadius: '4px', padding: '6px 12px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 'bold' }}
          title="Refit to locations"
        >
          <Focus size={16} /> Refit
        </button>
      </div>

      {/* Path Segment Info Overlay */}
      {activeSegment !== null && (
        <div style={{
          position: 'absolute',
          bottom: '16px',
          left: '16px',
          background: 'var(--overlay-bg)',
          backdropFilter: 'blur(8px)',
          border: '1px solid #3b82f6',
          borderRadius: '8px',
          padding: '16px',
          boxShadow: '0 10px 25px rgba(0,0,0,0.5)',
          color: 'var(--text-main)',
          zIndex: 10,
          minWidth: '240px'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
            <h4 style={{ margin: 0, fontSize: '0.9rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <div style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#f97316' }} />
              Segment Info
            </h4>
            <button 
              onClick={() => setActiveSegment(null)}
              style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '0 4px', fontSize: '1.2rem', lineHeight: 1 }}
            >
              ×
            </button>
          </div>
          <div style={{ fontSize: '0.85rem' }}>
            {(() => {
               const seg = sequenceSegments.find(s => s.index === activeSegment);
               if (!seg) return null;
               const isLinear = seg.moveType === 'movel' || seg.moveType === 'movep';
               return (
                 <>
                   <div style={{ marginBottom: '8px', paddingBottom: '8px', borderBottom: '1px solid var(--panel-border)' }}>
                     <strong style={{ color: 'var(--text-muted)' }}>Path Type: </strong> 
                     <span style={{ color: isLinear ? '#3b82f6' : '#f59e0b', fontWeight: 'bold' }}>
                       {isLinear ? 'Linear Location' : 'Non-Linear Joint'}
                     </span>
                     <span style={{ color: 'var(--text-muted)', marginLeft: '6px' }}>({seg.moveType})</span>
                   </div>
                   <div style={{ marginBottom: '4px', display: 'flex', justifyContent: 'space-between' }}>
                     <strong style={{ color: 'var(--text-muted)' }}>Start: </strong> 
                     <span style={{ color: 'var(--text-main)', fontFamily: 'monospace' }}>[{seg.start[0].toFixed(3)}, {seg.start[1].toFixed(3)}, {seg.start[2].toFixed(3)}]</span>
                   </div>
                   <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                     <strong style={{ color: 'var(--text-muted)' }}>End: </strong> 
                     <span style={{ color: 'var(--text-main)', fontFamily: 'monospace' }}>[{seg.end[0].toFixed(3)}, {seg.end[1].toFixed(3)}, {seg.end[2].toFixed(3)}]</span>
                   </div>
                 </>
               );
            })()}
          </div>
        </div>
      )}
    </div>
  );
};

export default CoordinateVisualizer;
