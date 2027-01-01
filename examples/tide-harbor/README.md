# Tide Harbor · 最后一车灯油 · 万人港城

Run `cargo tide play examples/tide-harbor/main.ts --platform desktop`. The same TypeScript entry runs on `web`, `ios` and `android`.

The keeper starts at the west refinery. Protect the lamp oil bound for the east lighthouse. All 480 trucks carry named orders on the same 5×5 road grid. Another 9,520 workers use the sidewalks and crossings. The city has 380 buildings, near and far representations, two streamed GLB landmarks, a freighter and two cranes.

| Controls | Action |
| --- | --- |
| WASD or arrows | Move the keeper |
| Click or P | Raycast a truck and inspect its manifest, route, ETA and delivery receipt |
| V | Switch between the truck camera and the keeper |
| C | Cycle through the overhead map, street view and quay panorama |
| B | Close the next bridge on the selected route, or the next road segment if there is no bridge. Press again to reopen it |
| Space / X | Toggle the central bridge / all five crossings |
| F / E | Repel a raid / light the east lighthouse |
| K / R | Save the whole shift for the next launch / restart |

In landscape, hold the lower left arrows to move. Tap **View** between them to cycle cameras. The shift continues during the panorama. Tap a truck or use **Scan**. **Track** follows it, **Keeper** returns the camera, and **Oil** reselects the tanker. **Detour**, **Bridge** and **Lock 5** change the selected route, central crossing and all five crossings. **Save** persists the shift. **Reset** starts over.

The mint ring marks your keeper. Get within 18 m of the red raider before the countdown expires. Each swing has a 0.4 s cooldown, including a miss. Each missed raid costs one of three lives. Once the oil arrives, move within 22 m of the east lighthouse at (128, 0) and light it. Following a truck moves only the camera. After a win or loss, restart to play again.

An alarm sounds when you close a road. A successful strike, the oil receipt and the beacon each have a distinct sound. ETA uses cruise speed and excludes time in queues. Trucks finish their current segment before rerouting. An equally short diversion may have the same ETA. The signed order stays attached to its truck on the return journey. Only `oil-001` supplies the lighthouse. The ledger, pedestrian routes and defense state use `tide-harbor.v4`. Earlier slots are left intact.

```sh
node tools/three/reference/beta2-flagship-harbor.mjs --logic
node tools/three/reference/beta2-flagship-harbor.mjs
node tools/three/reference/beta2-traffic.mjs
node tools/three/reference/beta3-harbor-visual.mjs
node tools/three/reference/beta3-harbor-touch.mjs web
node tools/three/reference/beta4-harbor-abcd.mjs --sweep
```

See the [acceptance report](../../docs/beta-2.zh-CN.md), [touch checks](../../docs/beta-3.zh-CN.md), [traffic limits](../../docs/beta-2-traffic.zh-CN.md) and [four-way benchmark and mobile measurement guide](../../docs/beta-4.zh-CN.md).
