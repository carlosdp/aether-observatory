import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import { chassis } from '../src/f1/cars';
import { Circuit } from '../src/f1/circuit';
import { Entry, progress, races } from '../src/f1/timing';

test('interpolation crosses the line without reversing', () => {
  assert.equal(progress([0, 9900, 500, 10100], 250), 1);
});

for (const race of races) {
  test(race.name + ' replays stay on the circuit and retain a leader', () => {
    const track = new Circuit(race);
    const point = new Vector3();
    const previous = new Vector3();
    for (const clip of race.clips) {
      const entries = clip.cars.map((trace) => new Entry(race, trace));
      const hero = entries.find((e) => e.driver.number === clip.hero)!;
      for (let frame = 0; frame <= 40 * 30; frame++) {
        for (const entry of entries) {
          const last = entry.distance;
          entry.sample(frame / 30);
          assert.ok(entry.distance >= last && entry.position >= 1);
          assert.ok(entry.lap >= 1 && entry.lap <= race.laps);
        }
        assert.ok(entries.some((e) => e.position === 1));
        track.point(hero.distance, point);
        // Catch dropped fixes and discontinuities in the camera's path.
        if (frame) assert.ok(point.distanceTo(previous) < 8, clip.start + ' frame ' + frame);
        previous.copy(point);
      }
    }
    track.dispose();
  });
}

test('car mesh stays within its road footprint and has complete shader attributes', () => {
  const mesh = chassis();
  mesh.computeBoundingBox();
  const bounds = mesh.boundingBox!;
  const size = bounds.getSize(new Vector3());
  assert.ok(Math.abs(bounds.min.y) < 0.01, 'slicks touch the road');
  assert.ok(size.x > 1.8 && size.x < 2 && size.z > 4.8 && size.z < 5.2);
  assert.ok(size.y > 1 && size.y < 1.25);
  const count = mesh.getAttribute('position').count;
  for (const name of ['position', 'normal', 'uv', 'finish']) {
    const attribute = mesh.getAttribute(name);
    assert.equal(attribute.count, count);
    assert.ok(attribute.array.every(Number.isFinite));
  }
  assert.ok(mesh.index!.array.every((i) => i < count));
  mesh.dispose();
});
