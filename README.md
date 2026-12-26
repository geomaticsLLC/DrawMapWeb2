# DrawMapWeb2

DrawMap in a web browser. It draws the ESRI Shape file layers named in
`DrawMap_LinesAndPoints.cfg`: points, lines and polygon outlines, in Lat/Lon, UTM, Web
Mercator (a `.prj` naming `WGS_1984_Web_Mercator_Auxiliary_Sphere`) or State Plane
(a Transverse Mercator `.prj` such as `NAD_1983_StatePlane_Maine_West_FIPS_1802_Feet`). It has
the same tools as the Windows DrawMap:

- Full Extent, Zoom In, Zoom Out, Window (zoom to a window), Drag
- the pan buttons, mouse-wheel zoom and dragging
- ID (**Tools ▾ → ID**), which shows a feature's DBF record; choose ID again or press Esc to stop. Click the heading Field or Value
  in its window to sort the list: increasing, decreasing, then back to the file's order. Copy puts the whole list on the
  clipboard in the order shown, with the headings Field and Value as the first row, and a message says so for three seconds.
  Click near a point or line, or anywhere inside a polygon: a point or line within a few pixels of the click
  still wins, and inside polygons that overlap (a parcel in a town) the smallest one is chosen.
  For a polygon the first row is **Calculated area**, in square feet and acres, worked out from the shape
  (holes left out), not read from the .DBF file
- MapTips: rest the mouse on a road or point, or inside an area such as a flood zone, of a layer with `LAYERn_MAPTIP` and a small box shows
  the fields named there, for example `MAIN ST`. A speech-bubble button in the legend, or
  **Tools ▾ → MapTips ▸**, turns them off or on for each layer (see
  [MapTips](#maptips-maptip) below).
- What's Here (**Tools ▾ → Find ▸ → What's Here**): click a spot on the map and a small window lists what is there: the
  latitude and longitude, the elevation, the nearest street within 500 feet and how far away it is, the parcel, and the
  town, zones, building, flood zone, conserved land and water the spot is in. Layers that are turned off are searched
  too; point layers are not. Each click makes a new list; Cancel, Esc or another tool ends it (settings: see below)
- Within a distance (**Tools ▾ → Find ▸ → Within a distance**): choose the layer to find on and the layer to click a feature
  of, type a distance in feet (500 at first, up to 5,280) and click a feature; for example all crashes within 1,000 ft of an
  intersection. Any layer can be either one, points, lines or polygons, also when it is turned off. What has any part
  within that distance of the feature's edge is listed and shown in blue (the clicked feature is orange); touching or
  overlapping is 0 ft. Click a row to show that feature in gold, or a heading to sort. Copy puts the list on the clipboard;
  Save CSV downloads it with every field of the .dbf file. The columns are the layer's `LAYERn_WHATS_HERE` fields, else its
  `LAYERn_MAPTIP` fields, else a name field. At most the nearest 10,000 are listed
- Find a street (**Tools ▾ → Find ▸ → Street…**): type a street name, or part of one, and press Enter. One
  match zooms straight to it; several are listed, and a click on a row zooms there. The street
  is highlighted in yellow until Esc or the next Find.
- Find an intersection (**Tools ▾ → Find ▸ → Intersection…**): type two street names separated by `&`, for example
  `MAIN ST & ELM`, to zoom to where they meet. One name lists every intersection on that street.
- Find an address (**Tools ▾ → Find ▸ → Address…**): type a house number and street, for example `25 MAIN ST`,
  with `, TOWN` after it if the street is in more than one town. The road segment whose number
  range holds it is highlighted in yellow. A red dot marks the house: at the number's share of the
  way along the segment, 20 feet from the centerline at a right angle, on the side of the street
  whose range holds the number (odd and even numbers each on their own side).
- Bookmarks (**Tools ▾ → Bookmarks…**): save the current map view under a name and zoom back to it
  later with one click. Bookmarks are kept between sessions, so they are still there the next
  time you open the page (see [Bookmarks](#bookmarks-saved-map-views) below).
- Markups (**Tools ▾ → Markups…**): your own points and lines, each with a text, drawn on the
  map in magenta. Click one in the list to go back to it at the scale it was made at (see
  [Markups](#markups-your-own-points-and-lines) below).
- Save or Print Map (**Tools ▾ → Save or Print Map…**): puts the map now on the screen on a page with a title, legend, scale and
  north arrow, and saves it as a PDF or PNG file or prints it (see [Save or Print Map](#save-or-print-map) below).
- Google Map (**Tools ▾ → Show ▸ → Google ▸ → Map**): opens Google Maps in a new tab at the center of the map, at
  about the same scale. Google uses whole zoom levels only, so its scale is within about 1.4
  times DrawMap's. This sends the map center to Google; nothing else leaves your computer.
  To come back to where you are in Google Maps, see
  [Copying a location from Google Maps](#copying-a-location-from-google-maps) below.
- Street View (**Tools ▾ → Show ▸ → Google ▸ → Street View**): then left-click a street on the map, and
  Google Street View opens in a new tab at the point on the street nearest the click, showing the street
  photo nearest that point. The tool stays on for the next click; Esc or choosing it again ends it.
  Some browsers (Safari) hold the new tab back, because finding the street takes a moment after
  the click; then the Street View window shows an **Open Street View** button, and clicking it opens
  Street View there.
  Like Google Map, this sends only that point to Google. DrawMapPhone2 has it too:
  **Tools ▾ → Show → Street View**, then tap a street.
- Route (**Tools ▾ → Route ▸**, when the data has a road network): the fastest route, with its streets listed in miles. **Start-Stop**: click the start, then the stop; the next click starts another route, and every route found is listed. **Multi-Stop**: click the start, then each stop; each stop adds a leg, listed with the running total, and a right-click finishes the route. **Export to Google** opens the route as Google Maps driving directions. Esc, Cancel or another tool ends the tool and removes the route.
- Distance (**Tools ▾ → Measure ▸ → Distance**): each segment's bearing and distance, and the total distance, in feet and
  miles; for example `Segment 1, N 45.7388 E, 1,089 ft (0.21 mi.)`. The bearing is a quadrant
  bearing on the ellipsoid: N or S, a space, degrees with four decimals, a space, then E or W
- Elevation profile: with a contour layer (one with `LAYERn_INDEX_FIELD`, see
  [Index contours](#index-contours-index_field)), the Distance window has a **Profile** button. It
  shows the heights along the line as a chart, read where the line crosses the contours, with the
  lowest and highest point, the climb, the descent and the steepest slope (over 20 ft or more).
  Moving the mouse over the chart shows the height there and a red dot on the map line; where the
  same contour is crossed twice the line is dashed (the hilltop or hollow between is not known).
  Save CSV downloads the points (distance, elevation, Lat, Lon). DrawMapPhone2 has it too: its Profile button is under End.
- Area by polygon (**Tools ▾ → Measure ▸ → Area by polygon**): click the corners, then right-click to finish; its area is shown in square feet, acres and square miles
  (on the ellipsoid, using an equal-area projection)
- Counts within a box: drag a box on the map; the features of each layer inside it are counted, with totals
  of number fields by a field if the configuration names them (for example parcels by zone with
  total acres; see below)
- Go to a latitude and longitude (**Tools ▾ → Find ▸ → Lat-Lon…**): type them, and **Go to** centers the map there at the same
  scale, with a pale yellow dot (Esc removes it); the point may be outside the map. Latitude up to
  45 and longitude 65 to 72 west are accepted; the minus sign on the longitude may be left out.
- Copy a latitude and longitude (**Tools ▾ → Show ▸ → Lat-Lon**): then click a spot on the map; its latitude and longitude are copied as
  `43.657012, -70.258134` (ready to paste into Find ▸ Lat-Lon or Google Maps) and listed in the Lat-Lon window, and the spot gets the pale yellow dot. The tool stays on for the next click; Esc, Cancel or another tool ends it.
- Elevation (**Tools ▾ → Show ▸ → Elevation**): with a contour layer (one with `LAYERn_INDEX_FIELD`), click
  spots on the map and the Elevation window lists the height of each, for example `about 41.3 ft (between the 40
  and 42 ft contours)`. The height is worked out from the nearest contours around the spot, whether or not
  they are drawn at this scale. Where only one contour value is around it (a hilltop, a hollow or level ground) it
  says `near` that value, and outside the contours `not known`. Cancel or Esc ends it.
  DrawMapPhone2 shows the height at the top of the map.
- a scale bar and a north arrow
- the scale box at the lower right, for example `1" = 50 ft`: the map scale, ground feet to one
  inch of screen, in the legend's colors (see-through white with a thin gray border). Above 5,280 ft
  it is in miles, for example `1" = 2.5 mi`. The scale is
  measured like `LABEL_SCALE`, `MIN_SCALE` and `MAX_SCALE`, so it shows the number to use for
  them; those are always in feet, so multiply miles by 5,280. It changes with every zoom, and also when the window is resized
- a legend with a check box in front of each layer: a click turns the layer off or on, and the
  choice is remembered in this browser (like the bookmarks) for each data folder. The legend
  lists the layers in the reverse order they are drawn: the layer on top of the Legend list is
  drawn last, topmost, and the layer at the bottom of the Legend list is drawn first, bottommost
  (see [Drawing order](#drawing-order-layer_order_bottom_to_top) below)
- layers reordered by dragging in the legend: hold a layer's row and move it up or down; a black
  line shows where it will go, and the layer moves there when you let go (a click without
  moving still turns it off or on). The order is remembered in this browser (in Windows: in
  `DrawMap_LayerOrder.txt` in `WORKING_FOLDER`) until the CFG's `LAYER_ORDER_BOTTOM_TO_TOP` changes;
  the `O` key puts the layers back in the CFG's order (on the phone: drag them back)
- the version, in the status bar when you press `V` (for example `DrawMap version 20261220:08`): it is
  the date and hour the release was published (`YYYYMMDD:HH`), so it shows which release this browser
  is running (the Windows DrawMap shows the date and hour it was built, for example `20261220:08`)
- a small arrow beside LEGEND: a click on the legend's title row folds the legend away to that row,
  and a second click opens it again (key L); remembered in this browser (in Windows: in
  `DrawMap_Legend.txt` in `WORKING_FOLDER`)
- a small arrow left of the name of each checked layer that has a list of colors: a click hides the
  list, so only the name shows, and another click shows it again; the layer stays checked and on the
  map, and the browser remembers it (Windows: `DrawMap_LegendLayers.txt` in `WORKING_FOLDER`)
- clickable color boxes in the legend: a click on any color box of a polygon layer (Parcels, Building Footprints,
  Flood Zones, Conserved Lands) turns its fill colors off, leaving its outlines on the map, and another
  click turns them on again. A line layer with colors by a field (Rivers, Small Streams, Trails) works the same way: with its
  colors off its lines are thin and gray. A layer with a list of colors also has a small striped box beside its name.
  The browser remembers it, as DrawMapPC2 does
- parcels shaded by acres on the Maine map, from pale pink (under 0.25 acre) to dark purple (25 acres and over), as in
  DrawMapPC2. The acres are calculated from the shapes; they are not surveyed or deeded acres
- smaller legend text, 80% of the other text (as in Windows), with the rows close together, so a
  long legend covers less of the map; DrawMapPhone2 uses 85% and keeps each row a full line high,
  so a finger can still hit its check box
- a notice when a new version is published: the page checks the site when it opens, every 30
  minutes and when you come back to it; if a newer release is out, a yellow bar at the top says
  **A new version of DrawMap (YYYYMMDD:HH) is ready** with **Reload** (load it now) and **Later**
- the map view is remembered: the next visit opens on the area shown when the page was closed
  (Full Extent shows the whole map)

The toolbar has Full Extent, Zoom In, Zoom Out, the pan buttons, &lt;Prev, Next&gt;, Window, Drag,
**Tools ▾** and Open Folder. The **Tools ▾** list has four groups, separated by lines:

1. Shortcuts…
2. ID, Measure ▸
3. Find ▸, Show ▸, Route ▸
4. MapTips ▸ (only when a layer has `LAYERn_MAPTIP`), Bookmarks…, Markups…, Save or Print Map…

**Measure ▸** holds Distance and Area by polygon.

**Find ▸** has What's Here and Within a distance first, then the address, street and intersection searches the configuration sets up, then Lat-Lon.

**Show ▸** has three groups, separated by lines: Lat-Lon, Elevation and Google ▸ (Map, Street View); Area within
time limit and Area by time rings (the two time areas need a road network); and Counts within a box.

A tool that stays on (Start-Stop, Multi-Stop, Distance, Area by polygon, ID) shows as pressed in the
list. Opening the list keeps it on, so choosing it again turns it off; Esc or another toolbar
button also ends it.

### Keyboard shortcuts

Windows and web (each key does what its button does, and nothing while that button is grayed
out; keys are ignored while you type in a box, or with Ctrl or Alt held down). The tooltips
show the key too.

**Tools ▾ → Shortcuts…** (the first entry), or the `?` key, opens this list in a small window that
stays open while you use the map: opening it does not end the tool that is on, and the keys keep
working while it is open. Move it by its title bar; it opens
again where you left it, also the next time (Windows: `DrawMap_Shortcuts.txt` in `WORKING_FOLDER`;
web: this browser). **Cancel**, choosing Shortcuts… again, or `?` closes it.

| Key | Does |
|---|---|
| `F` | Full Extent |
| `+` or `=` | Zoom In |
| `-` | Zoom Out |
| Arrow keys | Pan left, right, up, down |
| `P` / `N` | &lt;Prev / Next&gt; |
| `W` | Window |
| `D` | Drag |
| `I` | ID |
| `T` | MapTips: all on, or all off when any is on |
| `L` | Hide or show the legend |
| `O` | Layers back in the CFG's order (after dragging them in the legend) |
| `B` | Bookmarks… |
| `M` | Markups… |
| `Backspace` | Distance and Area by polygon: take back the last point |
| `Esc` | End the tool in use |
| `V` | Show the version in the status bar |
| `?` | Open or close the Shortcuts list |

## Privacy

The page is plain HTML and JavaScript and has no server. When you open a folder, your browser
reads the files on your own computer. Nothing is uploaded. Apart from the public sample data in
`data/`, the repository holds only the program; `.gitignore` blocks Shape, DBF, CSV and .cfg
files everywhere else so they cannot be committed by mistake.

## Sample data

`data/maine/` holds public Maine data (E911 roads, road intersections, town boundaries, parcels, contours, FEMA flood zones,
conserved lands, lakes, rivers, streams, sea level rise, hurricane storm surge, crashes, daily traffic and more) with
its own `DrawMap_LinesAndPoints.txt`. Anyone can view it with **Show the Maine sample data** on
the start page, or with the link `https://geomaticsllc.github.io/DrawMapWeb2/?data=maine`. Anything
in `data/` can be downloaded by anyone.

The flood zones (LAYER11, Maine_Flood_Zones, from FEMA) and the conserved lands (LAYER12, Maine_Conserved_Lands, from the
State of Maine) cover the whole state and lie under all the other layers. A blank place on the flood layer does not mean
there is no flood risk, and the conserved land lines are approximate.

The lakes (LAYER13), rivers (LAYER14) and small streams (LAYER15) are the Maine part of the USGS National Atlas water layers
(1:1,000,000 scale), so shorelines are approximate when zoomed far in. The small streams are drawn when zoomed in to
100,000 ft per inch or closer.

The sea level rise layer (LAYER16, Maine_Sea_Level_Rise) shows the land newly under water when the sea is 1.2, 1.6, 3.9, 6.1,
8.8 or 10.9 feet above the highest astronomical tide, each spot by the lowest level that reaches it. Source: Maine Geological
Survey, Sea Level Rise/Storm Surge Scenarios, 2018 (P. A. Slovinsky, S. Rickerich and C. H. Halsted, prepared with NOAA funding).
The hurricane surge layer (LAYER17, Maine_Hurricane_Surge) shows the land the worst case of a Category 1 to 4 hurricane would flood
at high tide, by the lowest category that reaches it. Source: NOAA National Hurricane Center, National Storm Surge Risk Maps,
version 4 (June 2026). Both start turned off: check them in the legend.

These two layers are for general planning only, not for a single parcel, navigation, permits or evacuation; ask local officials for
those. The sea level scenarios are plain water heights on land surveys from 2006 to 2011. The surge maps leave out waves, rain and
river flooding, and no single hurricane floods the whole area shown. The shapes were simplified for this map (lines moved up to about 10 feet
for sea level and 25 feet for surge, and areas under about 0.1 and 0.2 acre left out), so a blank place does not mean no risk.

The crash layer (LAYER18, Maine_Crashes) has a dot for each of the 168,177 crashes reported to the police from 2021 to 2025, colored
by the worst injury, and drawn at 5,000 feet to the inch or closer. Of several crashes at one spot the worst is on top, and ID and
the MapTip show that one with the number of crashes there. Source: MaineDOT Crash Locations - 5 Years. The daily traffic layer
(LAYER19, Maine_Daily_Traffic) colors the public roads by the average number of vehicles a day over the year (factored AADT).
Source: MaineDOT Public Roads; lines simplified by up to 1 meter. Both were downloaded on December 25, 2026, and start turned off.

A crash's position comes from the road and mileage in its record, so a dot can be a little off. More crashes on a road does not by
itself mean it is more dangerous: busy roads have more. The traffic numbers are yearly averages, and many may be estimates rather than
counts. MaineDOT disclaims responsibility for damages from use of the data.

The sample `DrawMap_LinesAndPoints.txt` has a commented-out stub line for each newer setting, for
every layer, after the layer's last line, for example:

```
'LAYER1_MAPTIP_FORMAT={RD1} & {RD2}
'LAYER1_MIN_SCALE=
'LAYER1_MAX_SCALE=
'LAYER1_COUNT_GROUP=TOWN
'LAYER1_COUNT_SUM=
```

A line that starts with an apostrophe is a comment, so the stubs change nothing. To use one, remove
the apostrophe and fill in the value (a blank value means no setting); see MapTips, Zoom limits and
Counts within a box below. LAYER1 and LAYER2 have examples from fields the file already names; the
other layers' values are blank. The Windows `DrawMap_LinesAndPoints.cfg` has the same stubs, and the
phone site keeps its own copy of this file, which wins there, so change both to change both maps
(except `LAYERn_MAPTIP_SIZE`, which only DrawMapWeb2 reads).

To add another data set, make a folder `data/<name>/` with the Shape files (.shp, .shx, .dbf,
.prj) and a `DrawMap_LinesAndPoints.txt`, run `tools/make-manifest.ps1` (GitHub Pages can't list
a folder, so the page reads the `files.json` it writes), and open `?data=<name>`. GitHub refuses
files over 100 MB, and a Pages site may hold at most 1 GB.

Sample data shows as soon as the small layers are read (about 9 MB for Maine). The layers with a .shp file over 8 MB (the
roads, the Biddeford contours, the flood zones and the conserved lands) and then the road network for Route follow while the map can already be used, and the
sea level, surge, crash and daily traffic layers last, about 215 MB in all: the status bar says `loading...` for them, Elevation and Profile turn on when the contours are there, and Route when the road
network is. Find ▸ Street, Find ▸ Address and Counts within a box wait for a layer they need. The big layers must lie inside the area of
the small ones, which sets the full map view. The browser keeps the .shp and .rgraph files, so a later visit does not download them
again unless they have changed (`files.json` has a hash of each: run `tools/make-manifest.ps1` after every change, or browsers keep
showing the old copy). Your own folder is read from your computer as before, all layers before the map shows.

## Using it

1. Put `DrawMap_LinesAndPoints.cfg` in the folder that holds your Shape files, or in a folder
   above them. Some browsers don't show .cfg files to web pages. If the page says it can't find
   the file, rename it `DrawMap_LinesAndPoints.txt` (a .txt file whose name starts with
   `DrawMap` is accepted).
2. Open the page and click **Open Folder…**, then choose that folder. The browser asks you to
   let the site view the files.
3. Edge and Chrome remember the folder. On the next visit the map opens straight away, or
   after one click on **Open "folder" again**. If Chrome offers **Allow on every visit**,
   choose it so it doesn't ask again.

Firefox and Safari work too, but they can't remember the folder, so you choose it each time.

### Differences from the Windows DrawMap

| Setting or feature | Web version |
|---|---|
| `LAYERn=` paths | Only the file name is used. The file is looked for in the opened folder and up to 3 levels of subfolders. |
| `WORKING_FOLDER` and `LAYERn_CREATE_SIDX` | Accepted, but ignored. |
| `.sidx` spatial index files | Not needed. ID finds the record number directly and reads only that record from the .DBF file. |
| Version (key `V`, in the status bar) | The date and hour the release was published, for example `20261220:08` (`YYYYMMDD:HH`); a second release in the same hour ends in `.1`, the next in `.2`. The Windows version shows the date and hour the program was built, for example `20261220:08`, which changes with every compile that has a change (`.1`, `.2` in the same hour). |

All the other settings work the same way: symbol type (`DOT`, `SQUARE`, `TRIANGLE`,
`DIAMOND`, `CROSS` or `STAR` for points), size and color,
`MAP_BACKGROUND_COLOR`, and `LOWER_LEFT_LAT_LON` / `UPPER_RIGHT_LAT_LON` (leave both out to
draw the whole files).

### Drawing order (LAYER_ORDER_BOTTOM_TO_TOP)

Which layer is drawn on top can be set whatever its LAYERn number (Windows, web and the phone
version):

```
LAYER_ORDER_BOTTOM_TO_TOP=12,11,15,14,13,10,8,3,7,4,5,2,1,6,9
```

| Setting | Meaning |
|---|---|
| `LAYER_ORDER_BOTTOM_TO_TOP` | The layer numbers in drawing order, separated by commas: the first is drawn first, at the bottom, each later one over the ones before it, and the last on top. Here LAYER12 (the conserved lands) is drawn first, under everything, and LAYER9 (the geodetic control points) last, on top. |

- The LEGEND lists the layers in the reverse order they are drawn. The layer on top of the
  Legend list is drawn last, topmost. The layer at the bottom of the Legend list is drawn first,
  bottommost. With the example the legend reads, from the top: LAYER9, LAYER6, LAYER1, LAYER2,
  LAYER5, LAYER4, LAYER7, LAYER3, LAYER8, LAYER10, LAYER13, LAYER14, LAYER15, LAYER11, LAYER12.
- The LAYERn numbers themselves do not change: the other settings still use them, and the status
  bar counts still list LAYER1 first.
- A layer left out of the list is drawn first, under the listed layers (the highest number
  first), so it is at the bottom of the legend. A number above `NUM_LAYERS_TO_DISPLAY` is
  skipped, and a number listed twice counts once; anything that is not a layer number is an error.
- Without the line the highest-numbered layer is drawn first, so LAYER1 is on top and the legend
  lists LAYER1 first.
- You can also drag a layer up or down in the legend; that order is kept in the browser until
  this line changes, and the `O` key goes back to it.
- Street labels are still drawn over every layer. The phone site's copy of the Maine sample
  has the same settings, contours included, except that it has no lakes, rivers or small streams, no
  parcel shading, and the normal size of the parcels' MapTip box.

### Filled polygons (FILL_COLOR)

Polygon layers are drawn as outlines unless they have a fill color (both versions):

```
LAYER3_FILL_COLOR=LIGHT GREEN
LAYER3_FILL_OPACITY=40
```

| Setting | Meaning |
|---|---|
| `LAYERn_COLOR_SIZES_MM` | Line layers with `COLOR_VALUES`: the line width of some of the values in millimeters, e.g. `SMALL:0.45, MEDIUM:0.8`. The others are `SYMBOL_SIZE_MM` wide. |
| `LAYERn_FILL_COLOR` | Fill color, written like `SYMBOL_COLOR` (a name, `#RRGGBB` or `R,G,B`). Polygon layers only. The outline is still drawn on top in `SYMBOL_COLOR`, and holes (a lake inside a town) stay empty. |
| `LAYERn_FILL_OPACITY` | How solid the fill is, in percent: 100 = solid (the default), 40 = see-through. |

A fill hides the layers drawn under it, so put a filled layer early in
`LAYER_ORDER_BOTTOM_TO_TOP` (near the bottom of the legend). Without that line lower layer
numbers are drawn on top, so a filled layer is usually the last one.

### Colors by value (COLOR_FIELD)

Points, lines and polygons can be colored by the value of one of the layer's .DBF fields (all
versions). Use `COLOR_VALUES` for single values, text or numbers:

```
LAYER3_COLOR_FIELD=PARTY
LAYER3_COLOR_VALUES=D:BLUE:Democrat, R:RED:Republican, I:GREEN:Independent
LAYER3_FILL_OPACITY=40
```

or `COLOR_RANGES` for ranges of numbers:

```
LAYER1_COLOR_FIELD=ELEV
LAYER1_COLOR_RANGES=0-100:BLUE, 100-500:GREEN, 500-1000:ORANGE, 1000+:RED
```

| Setting | Meaning |
|---|---|
| `LAYERn_COLOR_FIELD` | The field with the values. It needs `COLOR_VALUES` or `COLOR_RANGES` (one of them, not both). For a polygon layer, `CALC_ACRES` stands for the acres calculated from each shape, the same area ID shows, with no .DBF field needed; it takes `COLOR_RANGES`. |
| `LAYERn_COLOR_VALUES` | `value:color` or `value:color:name`, separated by commas. The name is shown in the legend; without one the value is shown. The whole value must match, but capitals and extra spaces do not count, and numbers match as numbers (`1` is also `1.0`). A value or name with a comma, semicolon or colon goes in double quotes. `""` is the blank value, for example `"":GRAY:No data`. |
| `LAYERn_COLOR_RANGES` | The ranges and their colors, separated by commas. A range includes its lower number but not its upper one, so 100 is green here. `1000+` is 1000 and over; `<0` is under 0. Ranges may not overlap. A name for the legend may follow a second colon, as in `1000+:RED:Large` (default: the range, `1000 and over`). |

Colors are written like `SYMBOL_COLOR`. Points and lines are drawn in the color. Polygons are filled
with it, as solid as `FILL_OPACITY` says, and keep their outline in `SYMBOL_COLOR`.

Features with any other value keep the layer's own colors (polygons: `FILL_COLOR`, or no fill). The
legend lists the values or ranges under the layer's name, with "other" for those features. Where
points or lines cover each other, the highest range, or the last value in the list, is on top.

The Windows version writes the field's values to a small file, `<shape name>.colors`, beside the
Shape file. Copy it to the data folder with the Shape files, and the web versions read it instead
of the whole .DBF file. Without it they read the .DBF file. The values' colors, names and ranges are not in the
file, so you can change them without making it again.

### Index contours (INDEX_FIELD)

A contour layer can draw its index contours bolder, as on USGS maps (Windows, web and the phone version):

```
LAYER10_INDEX_FIELD=CONTOUR
LAYER10_INDEX_EVERY=10
LAYER10_INDEX_SIZE_MM=0.6
LAYER10_INDEX_COLOR=BROWN
```

| Setting | Meaning |
|---|---|
| `LAYERn_INDEX_FIELD` | The elevation field. Line layers only; not together with `COLOR_FIELD`. |
| `LAYERn_INDEX_EVERY` | A line whose value is a whole multiple of this number is an index contour (needed with `INDEX_FIELD`). With 2 ft contours, 10 makes every 5th line an index contour. |
| `LAYERn_INDEX_SIZE_MM` | Line width of the index contours in millimeters (default: twice `SYMBOL_SIZE_MM`). |
| `LAYERn_INDEX_COLOR` | Color of the index contours (default: `SYMBOL_COLOR`). |

The legend lists **index (every 10)** and **intermediate** under the layer's name. Like
`COLOR_FIELD`, the Windows version writes the field's values to `<shape name>.colors` beside the
Shape file; copy it to the web data folder so the web version need not read the whole .DBF file.

### Highlighting lines by value (HIGHLIGHT)

A layer with `COLOR_FIELD` or `INDEX_FIELD` can mark some of its lines with a see-through band
under them, like a highlighter pen, for example the contours over 300 ft (Windows, web and the phone version):

```
LAYER10_HIGHLIGHT=302+:ORANGE:Over 300 ft
```

| Setting | Meaning |
|---|---|
| `LAYERn_HIGHLIGHT` | Ranges of the field's values and their band colors, written like `COLOR_RANGES`, each with an optional name for the legend after a second colon. Line and polygon layers only. |
| `LAYERn_HIGHLIGHT_SIZE_MM` | The band's width in millimeters (default 2). |
| `LAYERn_HIGHLIGHT_OPACITY` | The band's opacity, 0 to 100 percent (default 50). |

The lines keep their own colors and widths, index contours and their numbers included; each
range is a row of the legend with a band under the line sample. A range includes its lower
number, so `300+` would include the 300 ft lines, and `302+` starts above them.

How to read `LAYER10_HIGHLIGHT=302+:ORANGE:Over 300 ft`, split at its colons:

| Part | Meaning |
|---|---|
| `302+` | The range: lines whose value is 302 or more (`+` means "and over"). |
| `ORANGE` | The band's color. |
| `Over 300 ft` | The name in the legend (optional; without it the legend shows `302 and over`). |

The 2 ft contours go 298, 300, 302 and so on, so `302+` marks only the lines above 300 ft, while
`300+` would also mark the lines at exactly 300 ft. Other ranges are written the same way:
`300-310:ORANGE:300 to 310 ft` is 300 up to but not including 310, and `<100:BLUE:Under 100 ft` is
under 100. Several ranges go on one line, separated by commas, for example
`302+:ORANGE:Over 300 ft, <20:BLUE:Under 20 ft`.

Contour files from ArcGIS often store the elevation with decimals, for example `12.00000`. The
Windows program can rewrite such a field as whole numbers, which also shrinks the .DBF file
(the Biddeford contours: 5.8 MB to 1.2 MB):

```
DrawMapPC2.exe /dbfinteger input.shp output.shp CONTOUR
```

It writes `output.dbf` and copies the `.shp`, `.shx`, `.prj` and `.cpg`; the input is not changed.
Nothing is written if any value is not a whole number. `output_dbfinteger.txt` lists only counts.

To make a big Shape file smaller, `DrawMapPC2.exe /simplify input.shp output.shp 3ft` drops
vertices that change the outline by less than the tolerance (Douglas-Peucker). Where neighboring
polygons, or lines that meet, share vertices, each shared vertex is kept in both or dropped in
both, so no gaps or overlaps open between them. The Biddeford 2 ft contours went from 190 MB to
68 MB at 3ft.

### Labels along lines (LABEL_FIELDS)

A line layer can show labels, such as street names, when you zoom in (both versions):

```
LAYER2_LABEL_FIELDS=StreetName,Suffix
LAYER2_LABEL_SCALE=500
```

| Setting | Meaning |
|---|---|
| `LAYERn_LABEL_FIELDS` | The fields that make the label, joined with spaces (`Main` + `St` = `Main St`). Line layers only. |
| `LAYERn_LABEL_SCALE` | Labels are shown when the map scale is this many feet to the inch on screen or less, that is, zoomed in at least that far (default 200). |
| `LAYERn_LABEL_POSITION` | `ABOVE` (default): just above the line. `ON_LINE`: in the line, which is left out under the text, in the line's color, as contour numbers on topographic maps. `ON_INDEX`: the same on the index contours only (needs `INDEX_FIELD`). |

Each label is black with a white halo, follows the direction of its line, sits just above it and is never upside down.

Contour numbers in the index contours:

```
LAYER10_LABEL_FIELDS=CONTOUR
LAYER10_LABEL_POSITION=ON_INDEX
```

With `ON_LINE` or `ON_INDEX` the number is centered on the line, in the line's color (the index color for index contours) with no halo, and the line has a gap under it.
To keep the map readable, some labels are left out:

- Labels go first on the longest straight stretches of line.
- A label that would overlap one already placed is left out.
- A name is not repeated within about 3 inches on the screen.
- A short or winding piece of line too short for its text gets no label.

Labels are drawn on top of every layer and are hidden with their layer in the legend. The
label texts are read once, after the map has loaded.

The Windows version writes them to a small names file, `<shape name>.labels`, beside the Shape
file (about 0.8 MB for the Maine roads, whose .DBF file is 70 MB). It is written again when the
.DBF file or `LABEL_FIELDS` changes. Copy it to the web data folder with the Shape files (and
run `tools\make-manifest.ps1`): the web version then downloads it instead of the whole .DBF file. Without it, or if it does not match the .DBF file, the web version reads the .DBF file.

### MapTips (MAPTIP)

A layer can show a small box with some of its fields when the mouse rests on one of its
features (Windows and web; the phone version, which has no mouse, shows it when a feature is tapped):

```
LAYER2_MAPTIP=STREETNAME,SUFFIX
LAYER2_MAPTIP_COLOR=WHITE
LAYER2_MAPTIP_OPACITY=78
LAYER2_MAPTIP_FIELD_NAMES=F
LAYER2_MAPTIP_COMMA=F
```

| Setting | Meaning |
|---|---|
| `LAYERn_MAPTIP` | The fields shown, separated by commas. All on one line in the box. |
| `LAYERn_MAPTIP_COLOR` | The box color, written like `SYMBOL_COLOR` (default: white, like the legend). |
| `LAYERn_MAPTIP_OPACITY` | How solid the box is, in percent (default: 78, like the legend). |
| `LAYERn_MAPTIP_SIZE` | The size of the box and its text, in percent, 50 to 300 (default: 100). Only DrawMapWeb2 has this setting. |
| `LAYERn_MAPTIP_FIELD_NAMES` | `T` shows each field as `NAME: value`; `F` shows only the values, and leaves out empty ones (default `T`). |
| `LAYERn_MAPTIP_COMMA` | `T` puts a comma between the fields; `F` only a space (default `F`). |
| `LAYERn_MAPTIP_FORMAT` | The box's own wording: each `{FIELD}` (one of the `MAPTIP` fields) is replaced by its value, for example `{RD1} & {RD2}` gives `MAIN ST & ELM ST`. It takes the place of `FIELD_NAMES` and `COMMA`. Extra spaces are dropped, and a feature whose fields are all empty gets no MapTip. A field not in `LAYERn_MAPTIP` is an error. |

The last six need `LAYERn_MAPTIP`; any other value than `T` or `F` is an error.

- The box shows for the nearest feature within 10 feet on the ground and goes away when the
  mouse moves off it, leaves the map or a button is pressed. Inside a polygon (such as a flood zone) it shows
  anywhere; a point or line within reach comes first, and of polygons that overlap the smallest. Layers that are turned off in the
  legend show no MapTips.
- The text in the box is smaller than the other text (72%, as in Windows and on the phone), so the
  box covers little of the map. The parcels (LAYER6) of the Maine sample data have a box 1.5 times
  as big.
- Each legend row of a layer with MapTips has a speech-bubble button after its check box: gold
  with dots when MapTips are on, white with a red slash when they are off. A click turns them off or on.
- **Tools ▾ → MapTips ▸** lists the same layers with a check mark for each one that is on, and
  **All On** and **All Off**. The menu item is there only when a layer has `LAYERn_MAPTIP`.
- The choice is kept between sessions: in Windows in `DrawMap_MapTips.txt` in `WORKING_FOLDER`
  (one line per layer: the Shape file, a tab, then ON or OFF), on the web in this browser's local
  storage, one set per data folder.

### Zoom limits (MIN_SCALE, MAX_SCALE)

A layer can be drawn only at some map scales (Windows and web, and the phone version), for
example parcels only when zoomed in:

```
LAYER4_MAX_SCALE=2000
```

| Setting | Meaning |
|---|---|
| `LAYERn_MAX_SCALE` | Drawn only when the map shows this many feet to the inch on the screen or less (zoomed in at least that far). |
| `LAYERn_MIN_SCALE` | Drawn only at this many feet to the inch or more (zoomed out at least that far). |

Feet to the inch are measured the same way as for `LABEL_SCALE`. Outside its scales a layer is
not drawn or labelled, and ID, MapTips and Street View skip it; its check box stays as it is and
its name in the legend turns gray. Find still finds its features. Each value must be a number
greater than 0, and `MIN_SCALE` must be less than `MAX_SCALE`.

### Layers that start turned off (START_OFF)

`LAYERn_START_OFF=T` (Windows and web; not the phone version) leaves a layer turned off in the legend until you turn it on. Your own
choice in the legend is kept from then on. The default is `F`.

### What's Here (WHATS_HERE)

**Tools ▾ → Find ▸ → What's Here** (Windows and web; not the phone version) works without any settings: for each
layer it shows the feature's MapTip, or else the first field whose name looks like a name (such as TOWN or ZONE), or
else just `yes`. Two settings choose what it shows:

```
LAYER4_WHATS_HERE=Property_L, LinkID:Map-Block-Lot, LUZone:Zone, CALC_ACRES
LAYER4_WHATS_HERE_LABEL=Parcel
```

| Setting | Meaning |
|---|---|
| `LAYERn_WHATS_HERE` | The DBF fields to show, separated by commas, each with a word before its value if you like (`FIELD:word`). `CALC_ACRES` is the area calculated from the shape. A blank field is left out. |
| `LAYERn_WHATS_HERE_LABEL` | The word that starts the layer's line. Without it the Shape file's name is used. |

- Polygon layers list the polygon the spot is in, line layers (with `MAPTIP` or `WHATS_HERE`) the nearest line within
  500 feet. The last line names the polygon layers that have nothing there.
- Right after the page opens, the last line names the big layers that are still loading: click again in a moment.

### Counts within a box (COUNT_GROUP, COUNT_SUM)

**Tools ▾ → Show ▸ → Counts within a box** (Windows and web; not the phone version) counts the features
in a box you drag on the map, for each layer drawn there, and can total a number field, for
example parcels by zone with their total acres:

```
LAYER4_COUNT_GROUP=ZONE
LAYER4_COUNT_SUM=ACRES
```

| Setting | Meaning |
|---|---|
| `LAYERn_COUNT_GROUP` | One DBF field: the features in the box are also counted for each value of this field (a blank value is listed as `(blank)`). |
| `LAYERn_COUNT_SUM` | One or more number fields, separated by commas: their totals for the layer and, with `COUNT_GROUP`, for each value. A value that is not a number is left out of the totals. |

- Hold the left button down and drag the box; the list appears in the **Counts within a box** window,
  starting with the box's area. **Copy** puts the list on the clipboard.
- A feature counts when any part of it is inside the box: a point inside it, a line that enters
  it, or a polygon that overlaps it (also a box drawn wholly inside a parcel).
- Only the layers drawn on the map are counted: a layer turned off in the legend, or outside its
  zoom limits, is skipped. A layer without these settings gets a plain count.
- Each new box replaces the last one. Esc, Cancel or another tool ends Counts within a box.
- The field values are read from the .DBF file once, the first time a layer is counted.

### Drive-Time Area

**Tools ▾ → Show ▸ → Area within time limit** and **Area by time rings** (Windows, web and the phone version; on the phone a tap takes the place of the left-click) show the roads you can drive to from a point in a given time.

- Left-click the starting point. For Area within time limit, type one or more numbers of minutes, for example `5, 10, 15` (up to 5 numbers, 120 at most). For Area by time rings, tick 5 to 10 and/or 10 to 15 minutes: only the roads first reached in that time are shaded. The point is moved to the nearest drivable road.
- The roads you can reach are shaded: the shortest time in green, then orange, red, purple and blue. A box lists the miles of road reached in each time.
- It uses the same road network, speeds, one-way rules and penalties as Route, so it is there only when Route is.
- Another left-click makes a new area. Esc, Cancel or another tool ends the tool and removes the area. On the phone, **End** stops the tool and **✕** removes the area.

### Save or Print Map

**Tools ▾ → Save or Print Map…** puts the map on a page of Letter, Legal or Tabloid paper, wide or tall. The title, the
legend, the scale with the north arrow, and the date can each be left off, and a preview shows the page.

- The page shows everything in the map window, with routes, measurements and markups. It is drawn again at 300 dots
  per inch, not copied from the screen. Paper has another shape than the window, so a little more map may show at two sides.
- The legend lists only the layers that are drawn. The scale (`1" =`) is that of the paper: print at actual size (100%).
- **Save As…** writes a PDF or PNG file, and **Print…** opens the browser's own print window. Nothing is uploaded.

### Bookmarks (saved map views)

Use **Tools ▾ → Bookmarks…** to save a map view under a name and go back to it later. All versions have it.

- **New…** saves the map view now on the screen. Type a name and press Enter. If that name is already in use (capital letters don't count), DrawMap asks before replacing the old view. **Mark Here** saves the view under the next number and marks the center of the map with that number.
- Click a name in the list to zoom to that view. You can go back with **&lt;Prev**.
- To delete a bookmark, click its name, then **Delete**, and answer OK (Windows: Yes). On the phone, tap the **✕** next to its name, then **Delete?**.

Bookmarks are kept between sessions:

| Version | Where bookmarks are kept |
|---|---|
| Windows | `DrawMap_Bookmarks.txt` in `WORKING_FOLDER`, or in the program's folder if `WORKING_FOLDER` is not set. It is a plain text file with one bookmark per line: the name, then the lower-left and upper-right corners in longitude and latitude, separated by tabs. |
| Web | This browser's local storage. Each data folder has its own list. Another browser or computer has its own bookmarks. Clearing the browser's site data deletes them. |

### Markups (your own points and lines)

**Tools ▾ → Markups…** opens a small window over the map with the list of markups (A-Z) and **New…** and **Delete** buttons. The window stays open while you work with the map.

- **New…** asks for **Point** or **Line** and the text. Then click the map: a point is one click; a line is a click for each of its points, then a right-click to finish. Esc cancels. The latitude and longitude of the points and the map scale on the screen are saved with it.
- Every markup is drawn on the map in magenta, with its text beside the point or the middle of the line.
- Click a markup in the list to center the map on it at the scale it was made at. You can go back with **&lt;Prev**.
- **Delete** removes the markup picked in the list, after you answer OK (Windows: Yes).

| Version | Where markups are kept |
|---|---|
| Windows | `DrawMap_Markups.txt` in `WORKING_FOLDER`, or in the program's folder if `WORKING_FOLDER` is not set. One markup per line, separated by tabs: POINT or LINE, the text, the scale (meters per pixel), then the points as `lon,lat;lon,lat`. |
| Web | This browser's local storage, one list per data folder, like the bookmarks. |

### Copying a location from Google Maps

Both versions (web and Windows) can take a location back from Google Maps through
**Tools ▾ → Find ▸ → Lat-Lon…**. There are two ways to copy it in Google Maps:

**A point on the map (keeps DrawMap's scale)**

1. Right-click the spot on the Google map.
2. The first line of the menu is its latitude and longitude, for example `43.49260, -70.45340`.
   Click that line: Google copies it ("Copied to clipboard").
3. In DrawMap, open **Tools ▾ → Find ▸ → Lat-Lon…**, click in **Latitude**, press **Ctrl+V** and click
   **Go to**. The map centers on that spot at its current scale.

**The center of Google's view (takes Google's scale)**

1. Click once in the browser's address bar (it selects the whole address) and press **Ctrl+C**.
   The address looks like `https://www.google.com/maps/@43.4926,-70.4534,15z/...`; `15z` is
   Google's zoom level.
2. In DrawMap, open **Tools ▾ → Find ▸ → Lat-Lon…**, click in **Latitude**, press **Ctrl+V** and click
   **Go to**. The map centers on Google's center and takes its scale.

Notes:

- The other way, from DrawMap to Google Maps: **Tools ▾ → Show ▸ → Lat-Lon**, click the spot, then
  paste into Google's search box and press Enter.
- Do not use Google's **Share** button: its short `maps.app.goo.gl` link does not hold the
  location, and DrawMap says so.
- In satellite view the address holds a height instead of a zoom level, so DrawMap moves there
  but keeps its own scale.
- In the Google Maps phone app, touch and hold a spot: its coordinates appear in the search box
  at the top, and a tap on them in the panel below copies them.

### Find a name (LOOKUP_FIELDS)

`LAYERn_LOOKUP_FIELDS=StreetName,LCity` adds an item with its label (for example **Street…**) to the **Tools ▾ → Find ▸** list (Windows, web and the phone version); every layer with this
setting gets its own item. Choose it, type a name, or part of one, and press Enter. Case is ignored and names that start with the text are listed
first. One match zooms straight to it; several open a list showing every field named and the
number of features. Click a row to zoom to it. The features found are highlighted in yellow
until Esc or the next Find. Each index is built from its .DBF file at its first Find.

| Setting | Meaning |
|---|---|
| `LAYERn_LOOKUP_FIELDS` | Fields listed for each match, e.g. `RD1,RD2,TOWN`. |
| `LAYERn_LOOKUP_SEARCH` | Which of them are searched, e.g. `RD1,RD2` (default: the first). With two or more, `MAIN ST & ELM ST` finds where the two roads meet. |
| `LAYERn_LOOKUP_SORT` | Fields the match list is sorted by, e.g. `TOWN` (default: names that start with the text first). |
| `LAYERn_LOOKUP_LABEL` | The menu item's label, e.g. `Intersection` gives **Intersection…** (default: the first field). |
| `LAYERn_LOOKUP_ORDER` | The item's position in the menu, 1 = top (default: the layer number). |

### Find Address (ADDRESS_RANGES)

A line layer with house-number ranges gets an **Address…** item in the **Tools ▾ → Find ▸** list (Windows, web and the phone version):

```
LAYER2_ADDRESS_RANGES=L_ADD_FROM,L_ADD_TO,R_ADD_FROM,R_ADD_TO
LAYER2_ADDRESS_STREET=STREETNAME,SUFFIX
LAYER2_ADDRESS_TOWN=LCITY
LAYER2_ADDRESS_ORDER=3
```

| Setting | Meaning |
|---|---|
| `LAYERn_ADDRESS_RANGES` | The four number fields: left from, left to, right from, right to. Left and right are as seen looking from the line's first point to its last (the usual E911 convention). |
| `LAYERn_ADDRESS_STREET` | The street name fields, joined with spaces (`MAIN` + `ST` = `MAIN ST`). |
| `LAYERn_ADDRESS_TOWN` | The town field (optional). With it, `25 MAIN ST, AUG` finds the town that starts with `AUG`. |
| `LAYERn_ADDRESS_LABEL` | The menu item's label (default: `Address`). |
| `LAYERn_ADDRESS_ORDER` | The item's position in the menu, 1 = top (default: the layer number). |

An exact street name comes before names that only start with or contain the text. When the
number is in no range, the message gives the street's lowest and highest numbers.

### Street suffixes (STREET_SUFFIX_FILE)

```
STREET_SUFFIX_FILE=Street_Suffixes.csv
LAYER2_LOOKUP_FIELDS=StreetName,Suffix,LCity
LAYER2_LOOKUP_SUFFIX=Suffix
```

| Setting | Meaning |
|---|---|
| `STREET_SUFFIX_FILE` | A CSV file whose first row names the columns `SUFFIX` and `VALUE` (for example `ST,STREET`). Find ▸ Address, and the other Find boxes with `LOOKUP_SUFFIX`, get a **List of Suffixes** button: it lists the suffixes, and clicking one puts it at the end of the street (replacing a suffix or full name already there). A full name typed, such as `MAIN STREET`, is searched as `MAIN ST`. The web version looks for the file by name in the opened folder; the Windows version takes a relative path from the configuration file's folder. |
| `LAYERn_LOOKUP_SUFFIX` | A suffix field searched together with the first search field, so `MAIN ST` finds StreetName `MAIN` with Suffix `ST`. It must also be in `LOOKUP_FIELDS`. |

## Publishing on GitHub Pages

1. On github.com, create a new **public** repository, for example `drawmap`. Pages is free
   for public repositories.
2. Upload this folder's contents with **Add file → Upload files**, or push them with git. The
   files must be at the top of the repository: `index.html`, `css/`, `js/`, `tools/`,
   `.nojekyll`.
3. Go to **Settings → Pages**. Under *Build and deployment*, choose **Deploy from a branch**,
   then branch **main**, folder **/ (root)**, and click **Save**.
4. After a minute or two the page is at `https://<your-account>.github.io/drawmap/`.
   Bookmark it, or make a desktop shortcut to it.

## Files

| File | Purpose |
|---|---|
| `index.html`, `css/app.css` | The page. |
| `js/app.js` | Toolbar, map view, mouse and keyboard, ID, Measure, Window, Drag, scale bar, north arrow. |
| `js/worker.js` | Reads the Shape files, draws the map image, finds features for ID and What's Here, and reads DBF records. Runs in a Web Worker so the page stays responsive. |
| `js/config.js` | Reads `DrawMap_LinesAndPoints.cfg`, with the same keys and checks as the Windows program. |
| `js/areatools.js` | The area calculations of Area by polygon and of ID (Calculated area, as `PolygonAreas.vb` in DrawMapPC2), and reading a latitude and longitude (or a Google Maps address) for Find ▸ Lat-Lon (the same as `MainForm.AreaLatLon.vb`). |
| `js/routing.js`, `js/routeworker.js` | The road network: Route and the two time areas. They run in their own Web Worker. |
| `js/savemap.js` | Save or Print Map: the paper sizes and the PDF file. |
| `js/geo.js` | UTM, Web Mercator and State Plane (Transverse Mercator from the `.prj`) to Lat/Lon, and geodetic distance. These give the same results as DataService2. |
| `js/sources.js` | Folder access, remembering the folder between visits, and reading the sample data. |
| `data/<name>/` | Public sample data sets; `files.json` lists the files (written by `tools/make-manifest.ps1`). |
| `js/testhooks.js`, `tools/devserver.ps1` | Testing on this computer only (`http://localhost:8765/?testdata`). |
| `tools/set-version.ps1` | Raises the `?v=N` number in the script addresses before each release, so browsers load new files at once. It also writes the date and hour of publishing, which the page shows when you press `V`. |
