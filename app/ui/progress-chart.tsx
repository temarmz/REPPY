import { Box, Small, Inline, Section, Paragraph, Svg, SvgGroup, SvgLine, SvgText, SvgPolyline, SvgCircle, Subheading } from './elements';
import { useLayoutEffect, useRef, useState } from 'react';
import type { WorkoutExercise } from '../reppy-data';
import { bestProgressSet, progressMetric, progressNumber, progressSetLabel, type ProgressEntry } from '../exercise-progress';
import Icon from './icon';
import { exerciseMetadata, repetitionWord } from '../workout-display';
import { ActionButton, Button } from './controls';

const dateLabel = (entry: ProgressEntry) => new Date(entry.timestamp).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
const timeLabel = (entry: ProgressEntry) => new Date(entry.timestamp).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const entryDate = (entry: ProgressEntry) => `${dateLabel(entry)} · Завершено в ${timeLabel(entry)}`;

const chartUnitLabels = { weight: 'кг', duration: 'сек.', reps: 'Повторы' };
const primaryPlotBottom = 145;
const plotDateInset = 36;
const pointRadius = 4;
const selectedPointRadius = 7;
const pointHitRadius = 22;
const markerGap = 4;

function ResultSets({ entry }: { entry: ProgressEntry }) {
  return <Box className="progress-sets">
    {entry.blocks.map((block, index) => {
      const visible = block.sets.filter((set) => set.valid);
      if (!visible.length) return null;

      const metadata = exerciseMetadata(block.exercise);
      const load = block.exercise.loadMode === 'external' ? 'С весом' : 'Свой вес';
      return <Box key={block.exercise.id}>
        <Small>{metadata.split(' · ').includes(load) ? metadata : `${metadata} · ${load}`}</Small>
        {entry.blocks.length > 1 && <Small>Блок {index + 1}</Small>}
        {visible.map((set) => <Inline className="progress-set" key={set.number}><Inline className="progress-set-number">{set.number}.</Inline> {progressSetLabel(block.exercise, set.result!)}</Inline>)}
      </Box>;
    })}
  </Box>;
}
export default function ProgressChart({ entries, exercise, go, sessionHref = (sessionId) => `/trainer/sessions/${sessionId}` }: { entries: ProgressEntry[]; exercise: WorkoutExercise; go: (path: string) => void; sessionHref?: (sessionId: string) => string }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [chartSize, setChartSize] = useState({ width: 600, height: primaryPlotBottom + plotDateInset });
  const chartWidth = Math.max(260, Math.min(600, chartSize.width));
  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const updateSize = ({ width, height }: DOMRectReadOnly) => {
      if (width > 0 && height > 0) setChartSize((size) => size.width === width && size.height === height ? size : { width, height });
    };
    updateSize(svg.getBoundingClientRect());
    const observer = new ResizeObserver(([entry]) => updateSize(entry.contentRect));
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);
  const chronological = [...entries].reverse();
  const monthly = entries.length > 60 || chronological.at(-1)!.timestamp - chronological[0].timestamp > 180 * 86400000;
  const months = new Map<number, ProgressEntry>();
  if (monthly) for (const entry of chronological) {
    const date = new Date(entry.timestamp);
    months.set(new Date(date.getFullYear(), date.getMonth(), 1).getTime(), entry);
  }
  const ordered = monthly ? [...months.values()] : chronological;
  const visibleEntries = [...ordered].reverse();
  const showReps = exercise.loadMode === 'external' && exercise.measureType === 'reps';
  const [selectedId, setSelectedId] = useState(entries[0].session.id);
  const selected = visibleEntries.find((entry) => entry.session.id === selectedId) ?? visibleEntries[0];
  const selectedIndex = visibleEntries.indexOf(selected);
  const primaryUnit = showReps ? 'weight' : exercise.measureType;
  const plotTimes = monthly ? [...months.keys()] : ordered.map((entry) => entry.timestamp);
  const minTime = plotTimes[0];
  const maxTime = plotTimes[plotTimes.length - 1];
  const left = 45;
  const right = chartWidth - 16;
  const timeline = ordered.map((entry, index) => ({
    x: maxTime === minTime ? (left + right) / 2 : left + (plotTimes[index] - minTime) / (maxTime - minTime) * (right - left),
    entry,
    isSelected: entry.session.id === selected.session.id,
  }));
  const selectedPointIndex = timeline.findIndex(({ isSelected }) => isSelected);
  const radius = (index: number) => index === selectedPointIndex ? selectedPointRadius : pointRadius;
  // The taller panel scales down first when the SVG height is capped.
  const chartScale = Math.min(chartSize.width / chartWidth, chartSize.height / (primaryPlotBottom + plotDateInset));
  const gap = markerGap / chartScale;
  const visibleMarkers = new Set([selectedPointIndex]);
  for (const index of [0, timeline.length - 1, ...timeline.keys()]) {
    if ([...visibleMarkers].every((other) => Math.abs(timeline[index].x - timeline[other].x) >= radius(index) + radius(other) + gap)) {
      visibleMarkers.add(index);
    }
  }

  const plot = (unit: keyof typeof chartUnitLabels, values: number[], secondary = false) => {
    const label = chartUnitLabels[unit];
    const bottom = secondary ? 109 : primaryPlotBottom;
    const top = 18;
    const paddedMaximum = Math.max(...values) * 1.1;
    const maximum = unit === 'reps'
      ? 2 * Math.max(1, Math.ceil(paddedMaximum / 2))
      : Math.max(1, Math.ceil(paddedMaximum));
    const points = timeline.map((point, index) => ({
      ...point,
      y: bottom - values[index] / maximum * (bottom - top),
    }));
    return <Box>
      <Box className="progress-chart-legend"><Inline className={secondary ? 'sets' : 'metric'}>{label}</Inline></Box>
      <Svg ref={secondary ? undefined : svgRef} className={secondary ? 'progress-chart-secondary' : undefined}
        viewBox={`0 0 ${chartWidth} ${bottom + plotDateInset}`} role="group" aria-label={`График результатов · ${label}`}>
        {[0, 0.5, 1].map((fraction) => {
          const y = bottom - (bottom - top) * fraction;
          return <SvgGroup key={fraction}>
            <SvgLine x1={left} x2={right} y1={y} y2={y} stroke="currentColor" opacity=".15" />
            <SvgText x={left - 7} y={y + 4} textAnchor="end">{progressNumber(maximum * fraction)}</SvgText>
          </SvgGroup>;
        })}
        <SvgLine x1={points[selectedPointIndex].x} x2={points[selectedPointIndex].x} y1={top} y2={bottom} stroke="currentColor" opacity=".25" />
        <SvgPolyline points={points.map(({ x, y }) => `${x},${y}`).join(' ')} fill="none" stroke="currentColor" strokeWidth="2" />
        {points.map(({ x, y, entry, isSelected }, index) => <SvgGroup key={entry.session.id} role="button" tabIndex={0}
          aria-label={`${entryDate(entry)}, ${entry.session.workoutSnapshot.name}, ${progressNumber(values[index])} ${unit === 'reps' ? repetitionWord(values[index]) : label}`}
          aria-pressed={isSelected} onClick={(event) => {
            const matrix = event.currentTarget.ownerSVGElement?.getScreenCTM();
            if (event.detail === 0 || !matrix) {
              setSelectedId(entry.session.id);
              return;
            }
            // Overlapping hit circles share pointer input. Pick the closest center.
            const cursor = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
            let closestIndex = index;
            let closestDistance = Number.POSITIVE_INFINITY;
            points.forEach((point, candidate) => {
              const distance = Math.hypot(point.x - cursor.x, point.y - cursor.y);
              if (distance <= pointHitRadius && (distance < closestDistance
                || (distance === closestDistance && visibleMarkers.has(candidate)))) {
                closestIndex = candidate;
                closestDistance = distance;
              }
            });
            setSelectedId(points[closestIndex].entry.session.id);
          }}
          onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedId(entry.session.id); } }}>
          <SvgCircle className="progress-point-hitarea" cx={x} cy={y} r={pointHitRadius} fill="transparent" />
          {visibleMarkers.has(index) && <SvgCircle className="progress-point-marker" cx={x} cy={y} r={radius(index)} fill="currentColor" />}
        </SvgGroup>)}
        <SvgText x={left} y={bottom + 27}>{dateLabel(ordered[0])}</SvgText>
        {ordered.length > 1 && <SvgText x={right} y={bottom + 27} textAnchor="end">{dateLabel(ordered[ordered.length - 1])}</SvgText>}
      </Svg>
    </Box>;
  };

  return <Section className="progress-chart">
    {monthly && <Paragraph className="progress-chart-unit">По месяцам · последнее занятие месяца</Paragraph>}
    {plot(primaryUnit, ordered.map((entry) => progressMetric(entry, 'max')))}
    {showReps && plot('reps', ordered.map((entry) => bestProgressSet(entry)?.actualReps ?? 0), true)}
    {entries.length === 1 && <Paragraph>Для динамики нужно ещё одно занятие.</Paragraph>}
    <Box className="progress-selected">
      <Box className="progress-selection-heading">
        <Button type="button" className="wide-secondary" aria-label="Предыдущее занятие" disabled={selectedIndex === visibleEntries.length - 1} onClick={() => setSelectedId(visibleEntries[selectedIndex + 1].session.id)}><Icon name="chevron-left" /></Button>
        <Subheading>{monthly ? new Date(selected.timestamp).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' }) : entryDate(selected)}</Subheading>
        <Button type="button" className="wide-secondary" aria-label="Следующее занятие" disabled={selectedIndex === 0} onClick={() => setSelectedId(visibleEntries[selectedIndex - 1].session.id)}><Icon name="chevron-right" /></Button>
      </Box>
      {monthly && <Small className="progress-selected-date">{entryDate(selected)}</Small>}
      <ResultSets entry={selected} />
      <ActionButton variant="secondary" onClick={() => go(sessionHref(selected.session.id))}>Открыть тренировку <Icon name="arrow-right" /></ActionButton>
    </Box>

  </Section>;
}
