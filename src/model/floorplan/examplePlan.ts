/**
 * A whole plan file: an office floor of about 19 × 19 m, traced from an 800 × 768 px plan image. It is what
 * `grenade model guide example` prints and what the builder's tests build. Scale: the plan printed "34 m2" on a room
 * 288 × 168 px, and five more rooms agreed.
 */
import type { PlanFile } from "./planFile.js";

export const EXAMPLE_PLAN: PlanFile = {
  version: 1,
  name: "office-floor",
  floors: [
    {
      label: "2nd Floor",
      scale: 0.0265,
      origin: [12, 745],
      wallHeight: 2.7,
      exterior: [
        { side: "N", from: [12, 42], to: [735, 42], windows: true },
        { side: "E", from: [735, 42], to: [735, 745], windows: true },
        { side: "W", from: [12, 42], to: [12, 745], windows: true },
        { side: "S", from: [12, 745], to: [735, 745] },
      ],
      columns: [
        [300, 185, 328, 213], [500, 185, 530, 213], [62, 425, 95, 448], [508, 432, 540, 462], [60, 195, 92, 213], [700, 42, 735, 62],
        [700, 268, 735, 286], [700, 440, 735, 460], [700, 603, 735, 621], [60, 42, 88, 54], [270, 42, 300, 54],
      ],
      rooms: [
        {
          name: "PO07", kind: "office", area: 34, rects: [[12, 42, 300, 213]],
          walls: [
            { side: "E", from: [300, 42], to: [300, 213] },
            { side: "S", from: [12, 213], to: [260, 213] },
            { side: "S", from: [260, 213], to: [300, 213], kind: "glass", doors: [[263, 297]] },
          ],
          furniture: [
            { type: "bench", rect: [22, 105, 148, 150], seats: [40, 82, 124] },
            { type: "bench", rect: [213, 105, 298, 150], seats: [235, 275] },
          ],
        },
        {
          name: "PO06", kind: "office", area: 19, rects: [[300, 42, 465, 213]],
          walls: [
            { side: "E", from: [465, 42], to: [465, 213] },
            { side: "S", from: [300, 213], to: [465, 213], kind: "glass", doors: [[428, 462]] },
          ],
          furniture: [{ type: "bench", rect: [302, 105, 428, 150], seats: [320, 362, 405] }],
        },
        {
          name: "PO05", kind: "office", area: 27, rects: [[465, 42, 735, 200], [465, 200, 590, 213]],
          walls: [
            { side: "S", from: [465, 213], to: [590, 213], kind: "glass", doors: [[553, 587]] },
            { side: "S", from: [590, 200], to: [735, 200] },
          ],
          furniture: [
            { type: "bench", rect: [470, 105, 550, 150], seats: [488, 530] },
            { type: "bench", rect: [605, 105, 730, 150], seats: [625, 665, 710] },
          ],
        },
        {
          name: "PO04", kind: "office", area: 9, rects: [[590, 200, 735, 300]],
          walls: [
            { side: "W", from: [590, 200], to: [590, 300], kind: "glass", doors: [[263, 297]] },
            { side: "S", from: [590, 300], to: [735, 300] },
          ],
          furniture: [{ type: "bench", rect: [648, 206, 700, 262], seats: [234] }],
        },
        {
          name: "PO03", kind: "office", area: 12, rects: [[590, 300, 735, 432]],
          walls: [
            { side: "W", from: [590, 300], to: [590, 432], kind: "glass", doors: [[396, 430]] },
            { side: "S", from: [590, 432], to: [735, 432] },
          ],
          furniture: [{ type: "bench", rect: [647, 342, 728, 400], seats: [668, 708] }],
        },
        {
          name: "PO02", kind: "office", area: 17, rects: [[590, 432, 735, 612]],
          walls: [
            { side: "W", from: [590, 432], to: [590, 612], kind: "glass", doors: [[436, 470]] },
            { side: "S", from: [590, 612], to: [735, 612] },
          ],
          furniture: [{ type: "bench", rect: [632, 487, 685, 600], seats: [510, 550, 588] }],
        },
        {
          name: "PO01", kind: "office", area: 17, rects: [[548, 612, 735, 745]],
          walls: [
            { side: "N", from: [548, 612], to: [590, 612], kind: "glass", doors: [[552, 587]] },
            { side: "W", from: [548, 612], to: [548, 745] },
          ],
          furniture: [{ type: "bench", rect: [605, 672, 730, 718], seats: [625, 665, 710] }],
        },
        {
          name: "PO08", kind: "office", area: 28, rects: [[12, 213, 260, 390]],
          walls: [
            { side: "E", from: [260, 213], to: [260, 390], kind: "glass", doors: [[353, 387]] },
            { side: "S", from: [12, 390], to: [260, 390] },
          ],
          furniture: [
            { type: "bench", rect: [52, 218, 102, 345], seats: [240, 280, 322] },
            { type: "bench", rect: [162, 218, 212, 345], seats: [240, 280, 322] },
          ],
        },
        {
          name: "PO09", kind: "office", area: 6, rects: [[68, 490, 140, 612]],
          walls: [
            { side: "N", from: [68, 490], to: [140, 490] },
            { side: "W", from: [68, 490], to: [68, 612], kind: "glass", doors: [[493, 525]] },
          ],
          furniture: [{ type: "bench", rect: [95, 532, 136, 588], seats: [115], monitors: false, seatsAlong: "x" }],
        },
        {
          name: "Meeting Room", kind: "conference", area: 9, rects: [[22, 615, 135, 735]],
          walls: [
            { side: "N", from: [12, 612], to: [135, 612], doors: [[24, 58]] },
            { side: "E", from: [135, 612], to: [135, 745] },
          ],
          furniture: [
            { type: "table", rect: [50, 665, 126, 702], seats: [64, 88, 112], chairs: "fabric" },
            { type: "screen", at: [78, 745], faces: "N" },
            { type: "plant", at: [120, 630] },
          ],
        },
        { name: "T1", kind: "coworking", rects: [[322, 240, 422, 400]], furniture: [{ type: "table", rect: [342, 258, 402, 385], seats: [280, 322, 365] }] },
        { name: "T2", kind: "coworking", rects: [[432, 240, 532, 400]], furniture: [{ type: "table", rect: [452, 258, 512, 385], seats: [280, 322, 365] }] },
        {
          name: "Living", kind: "other", rects: [[372, 425, 590, 612]],
          furniture: [
            { type: "rug", at: [437, 490], radius: 41 },
            { type: "sofa", rect: [400, 437, 476, 474], back: "N" },
            { type: "coffeeTable", at: [428, 493], radius: 11 },
            { type: "coffeeTable", at: [446, 488], radius: 8, height: 0.42 },
            { type: "armchair", at: [415, 522], back: "S" },
            { type: "armchair", at: [458, 518], back: "S" },
            { type: "block", rect: [505, 515, 523, 600], name: "screen wall", height: 2.1, material: "oak" },
          ],
        },
        {
          name: "Pantry", kind: "kitchen", rects: [[330, 437, 372, 612]],
          furniture: [
            { type: "counter", rect: [332, 445, 357, 555], sink: true, cabinet: "W" },
            { type: "fridge", rect: [332, 557, 357, 600] },
          ],
        },
        {
          name: "Bathrooms", kind: "bathroom", rects: [[140, 437, 330, 612]],
          walls: [
            { side: "N", from: [140, 437], to: [330, 437], doors: [[264, 296]] },
            { side: "W", from: [140, 437], to: [140, 612] },
            { side: "E", from: [330, 437], to: [330, 612] },
            { side: "W", from: [228, 437], to: [228, 500] },
            { side: "S", from: [140, 500], to: [330, 500], doors: [[196, 224], [240, 268]] },
            { side: "E", from: [232, 500], to: [232, 612] },
            { side: "S", from: [140, 556], to: [330, 556], doors: [[150, 176], [196, 222], [244, 270], [294, 320]] },
            { side: "E", from: [186, 556], to: [186, 612] },
            { side: "E", from: [284, 556], to: [284, 612] },
          ],
          furniture: [
            { type: "toilet", at: [163, 594] }, { type: "toilet", at: [209, 594] }, { type: "toilet", at: [258, 594] }, { type: "toilet", at: [307, 594] },
            { type: "basin", at: [160, 513] }, { type: "basin", at: [300, 513] },
          ],
        },
        {
          name: "Corridor", kind: "circulation",
          rects: [[12, 390, 140, 490], [12, 490, 68, 612], [140, 390, 260, 437], [260, 213, 590, 240], [260, 240, 322, 437], [322, 400, 532, 425], [422, 240, 432, 400], [532, 240, 590, 425]],
          furniture: [
            { type: "block", rect: [100, 437, 140, 480], name: "service shaft", material: "wall" },
            { type: "block", rect: [66, 455, 95, 482], name: "cabinet", height: 1.1 },
          ],
        },
        {
          name: "Stairs", kind: "circulation", rects: [[135, 612, 355, 745]],
          walls: [
            { side: "N", from: [135, 612], to: [355, 612] },
            { side: "E", from: [355, 612], to: [355, 745], doors: [[628, 662]] },
          ],
          furniture: [{ type: "stairs", rect: [150, 625, 300, 735], up: "W" }],
        },
        {
          name: "Vestíbulo", kind: "circulation", finish: "stone", rects: [[355, 612, 548, 690]],
          walls: [{ side: "N", from: [355, 612], to: [548, 612], kind: "glass", doors: [[408, 435], [435, 462]] }],
        },
        {
          name: "Elevators", kind: "circulation", rects: [[355, 690, 548, 745]],
          walls: [
            { side: "N", from: [355, 690], to: [548, 690], doors: [[368, 408, "lift"], [431, 471, "lift"], [495, 535, "lift"]] },
            { side: "E", from: [420, 690], to: [420, 745] },
            { side: "E", from: [482, 690], to: [482, 745] },
          ],
        },
      ],
    },
  ],
};
