# Feature Overview

## Organizations & Projects

Multi-tenancy: organization → project → campaign.

- Organization signup requests are approved/rejected by a platform admin; org admins manage members and can pre-authorize emails via invites that turn into memberships at registration
- Any signed-in user can browse every approved organization and request access with an optional note; org admins see the requester's name and note and approve or reject. Approval turns the pending membership into an active one; rejection drops the request and they may ask again
- Projects have `private`/`organization`/`public` visibility and project-scoped members with `admin` and `authoritative reviewer` roles
- The project campaign list and the campaign overview's task set cards show the same task progress: a completed/total count of tasks whose status is done, using the policy and agreement rules of task status. A second, lighter row in the same bar shows how many of the viewer's assigned tasks, including review assignments, they have answered; skipped assignments don't count. Each accessible campaign also offers CSV and GeoJSON annotation exports from its download icon without opening the campaign
- People are identified by display name everywhere members are listed or picked - the platform user directory, member tables and access requests. Email addresses reach platform admins only, so org and project admins run their membership by name; adding someone by a known address still works through the add-by-email box
- Per-organization tiler allowlists and an `allows_internal_storage` flag (see [tilers.md](tilers.md))
- Per-organization provider API keys: an org admin stores a named key once and any campaign in the org points its imagery source or basemap at it, so the secret is pasted (and rotated) in one place. A layer holds either its own encrypted key or an org key reference, never both; the tile proxy resolves whichever applies. Every surface that accepts a typed key - adding or replacing an organization key, a per-layer key, the Planet wizard - requires confirming it is read-only and least-privilege before it can be saved

Imagery registration runs per campaign. Each source reports how many slices have tiles. **Refresh imagery** re-registers all Planetary Computer searches for that source, even if their IDs have not expired. It also checks for newer items on hosted tilers that support ingest. Failed searches keep their previous IDs. Manual URLs stay unchanged. Campaign settings reports failed slices and interrupted refreshes.

## Campaign Modes

- **Task Mode** - Predefined annotation locations (points/polygons). Tasks are assigned to annotators who visit each location and label it.
  - **Task output** (campaign setting, fixed once tasks are annotated): `classify` tasks are finished by picking a label for the task's own geometry; `draw` tasks by drawing shapes around it. In a draw campaign Task mode carries the drawing tools, every shape is saved against the current task (`output_of_task_id`), and the task is finished with **Done**, **Nothing here** or **Skip**.
  - Choose **Reopen** before deleting your last task shape after **Done** or drawing after **Nothing here**. This removes your answer, notes, review flag and recorded time but keeps your shapes. Submit again when finished.
  - Each annotator's task row stores its outcome (`labelled`, `skipped`, `drawn`, `none_found`), which is what task status compares across annotators.
- **Explore Mode** - Free-form annotation. Annotators navigate freely and create annotations anywhere within the campaign's bounding box.

Every campaign supports both; who may do what is governed by the labelling policy (five audience axes: explore, unassigned tasks, assigned tasks, counting toward completion, modifying others' annotations). See [labelling-policy.md](labelling-policy.md). The annotation page opens in Tasks while a task the viewer may answer is still waiting on them, and in Explore otherwise; `?mode=` in the link overrides it.

## Imagery Configuration

### STAC Integration

- Browse public STAC catalogs via StacIndex API
- Microsoft Planetary Computer (MPC) with preset collections (Sentinel-2, Landsat, NAIP, Sentinel-1, etc.)
- Support for any public STAC catalog (experimental for non-MPC)
- CQL2-JSON search query builder with `{sliceStart}`/`{sliceEnd}` datetime placeholders
- Cloud cover filtering with `isNull OR <=` pattern (handles SAR/non-optical collections)
- Dynamic cloud cover availablility detection from catalog metadata

### Planet Basemaps

- Add a source straight from a Planet basemap **series** (global monthly, quarterly, NICFI medres): the wizard lists the series the organization's Planet key can see, and expands the chosen one into collections and slices in one step
- Planet publishes its temporal structure through the Basemaps API rather than STAC, and serves finished XYZ tiles - so these sources need no search, no mosaic registration and no tiler
- Analytic series offer their renderings as visualizations (Visual, False Color, NDVI) via Planet's `proc` parameter; visual series have the one rendering
- Group into windows by month, quarter, year, or the whole series, with the nth mosaic of each window as its cover. Or take the windows from another series (such as a yearly one): each of its mosaics becomes one window and its cover, with this series' mosaics inside its dates as the slices, and mosaics outside every cover are listed
- Mosaics Planet cannot serve tiles for are listed with the reason rather than silently skipped
- The key is either one of the organization's shared keys or one the person setting up the campaign provides for it alone; both are used only by the backend tile proxy. Browse requests carry the credential in the request body, never a query string

### Temporal Structure of Imagery Sources

- **Collections** - top-level time windows (e.g. monthly)
- **Slices** - sub-periods within each collection (e.g. weekly) that annotators can browse
- **Cover slice** - default visible slice per collection, can use different compositing (e.g. median)
- Configurable collection period and slice intervals. Can be generated by a battern (i.e monthly collections and weekly slices)

### Visualization

- Multiple named visualizations per source (e.g. True Color, NDVI, False Color)
- Per-visualization parameters: assets, rescale, colormap, expression, color formula, compositing method, resampling, nodata, pixel masking
- Presets for common collections (band combinations, rescale ranges)
- Post-creation editing of viz params from settings page
- Live adjustment on the annotation page: the sliders button in the map header (or `K`) opens an editor over the map for the STAC visualization on screen. It changes bands (RGB, single band or index expression), range, colormap, gamma, contrast, saturation, resampling, nodata and the raw color formula, and the map redraws as you edit. Edits save in your browser straight away and only you see them; Reset restores the campaign's version. The **+** beside a source in the layer menu adds a visualization of your own, starting from the one shown. Campaign admins can **Save for everyone**, which writes the edit to the campaign's visualization (or adds the new one) for all annotators. Compositing and masking stay in campaign settings, because changing them needs the imagery registered again
- Per-source max native zoom: the deepest zoom the provider serves real pixels for; past it the map upscales instead of requesting tiles that cannot get any sharper (basemaps and custom maps already had this)

### Campaign duplication

- Duplicate a campaign from the project campaign list (admin): full setup copy (imagery, views, layouts, labels, forms, policy, time series, basemaps, custom maps, vector layers, embeddings)
- Tasks (with task sets, reset to pending), annotations, and personal user layouts are each copied only on explicit opt-in; task-linked annotations require the tasks to be copied too
- Copying tasks asks whether the explicit assignments come along; tasks a labelling agent holds are always freed in the copy, since an agent is registered for one campaign and cannot work another
- The copy can land in another project the user administers ("Copy into" in the duplicate dialog). Nothing naming a user travels there - annotations, task assignments and personal layouts are left behind, since the target project need not have those people - and tasks (locations and sets, unassigned) stay the one opt-in
- Across organizations the copy also drops the sources' pointers at the source organization's shared API keys, and is refused outright when the target organization may not use a tiler or the internal storage the campaign's imagery needs

### Views & Canvas

- Multiple views per campaign - each view is an ordered set of imagery sources; all their collections are browsable in it
- Views are authored by campaign admins in the annotation page's edit mode (create, rename, reorder, delete, source membership); a campaign is annotatable once its first view exists
- In the annotation page's **Edit Layout > Views**, campaign admins can reorder the selected view's sources with up/down arrows. Order saves immediately on the server for everyone using that view, independently of personal layout changes. Each task starts on the first source with collections, at its starred starting collection or else its earliest windowed collection. Switching sources (`I` or the source selector) picks available imagery overlapping the current period, or the nearest period if none overlaps. Without a dated match it uses the target source's starting collection. The same order drives the source selector and keyboard cycling. Upcoming-task preloading warms the cover slice of every collection of every source in the view, whether or not the layout shows a window for it or windows are synchronized. In **Edit Layout**, each hidden panel has a **Preload** checkbox to leave its collection out; the choice is remembered per browser, and the collection a task starts on and those with a panel are always preloaded, and are loaded before the hidden ones.
- Drag-and-resize grid layout (react-grid-layout). In **Edit Layout**, drag a panel by its header or body; buttons and form fields remain interactive. Imagery windows are hidden with their header's **Hide** button, not by clicking their body.
- Save, Reset, and Cancel live in a fixed bottom row of the floating **Edit Layout** panel. The actions stay visible while its contents scroll, and the Save menu opens upwards to stay on screen. Minimize remains in the header; expand the panel after minimizing it to access the actions.
- In **Edit Layout > Map navigation**, move the timeline and imagery selectors into separate resizable panels with horizontal or vertical orientation. The timeline starts beside the map vertically, or directly below it horizontally, sharing the map's original footprint without moving neighboring panels. Both remain freely draggable and resizable. Detached imagery always shows source radio choices, with smaller, directly selectable visualizations beneath each source. Collections and dates start as compact dropdowns without headings, separated by subtle dividers. In Edit Layout, click **Expand** or **Collapse** to choose whether each shows its radio choices inline; this preference saves with the layout. Map action buttons stay in the map header. During layout editing, the entire timeline panel becomes an amber "Timeline" drag header; outside editing it returns to the slider with no header. Turn a separate panel off to return its controls to the map.
- **Slice navigation buttons** are enabled by default for newly created campaigns and can be toggled in the same section; existing campaigns keep their saved preference. They sit at the bottom of the main map, with single arrows for slices and double arrows for collections in one compact control. Mobile keeps its bottom-of-screen navigation and compact map controls regardless of the desktop arrangement. These preferences follow the personal or campaign-default layout, including Save, Cancel, and Reset.
- **Panel spacing** is set next to the size of new panels (the sliders button above the hidden panels), from 0 px (panels touch) to 16 px; 6 px unless changed. It is a preference of the browser, not part of the saved layout: it applies at once, to every campaign and to panels on other screens.
- First-view setup guidance lives in the movable, resizable Layout panel rather
  than taking space above the canvas. Dragging and resizing end when focus is lost
  or a mouse release is missed, on both the main canvas and secondary screens.
- While dragging a panel in edit mode, holding it near the canvas's top or bottom edge scrolls the canvas automatically. Scrolling stops on release or focus loss and works in secondary screens too.
- Split between (Main map + minimap + control panel) and imagery windows items on the canvas. Prior are constant, latter may change.
- Personal layouts saved per user, default layouts per campaign; every collection of a view's sources is a window, and a layout only places windows and lists the ones it hides
- Per-view state (active slice, empty detection, selected viz), saved and restored when switching views
- Imagery windows (ImageryContainer) can be hidden from the canvas; a layout remembers what it hides, and a collection added to a view's source appears as a window on its own. The timeline sidebar lists the active source's collections within the selected view
- Multi-monitor pop-out: canvas cards can be sent to secondary browser windows, one grid per screen, persisted per user + campaign and restored with one click. While any card is on another screen the main canvas uses its own multi-screen layout, kept on that device, so the single-screen layout saved to the server never moves; bringing the last card home closes the screen and switches back

### Basemaps

- Multiple basemaps per campaign (ESRI, OpenTopoMap, Bing, custom)
- API-key-protected basemaps/XYZ sources: keys stored encrypted, tiles fetched through a backend proxy so the key never reaches the client
- Entering a key by hand requires confirming it is read-only and least-privilege (`shared/ui/ReadOnlyKeyConsent`) - the backend only ever reads imagery with it, so nothing more is needed
- Toggle via keyboard shortcut or layer selector

### Custom Layers

- **Custom maps (COG overlays)** - e.g. model predictions, rendered by the hosted tiler; continuous or categorical render config, colormaps, editable legend, optional MLOps link, internal-storage support
- **Vector layers (PMTiles)** - toggleable overlay layers fetched straight from storage; hover highlight, and a label-vector tool (`B`) that creates annotations from clicked vector features (single or batch)

## Visualizers

A visualizer is a published map: a full-screen viewer at `/v/<slug>` with a header bar, a date slider and a collapsible layer panel. Set up under Project > Visualizers.

- **An area of interest** - what the map opens on, and the extent this visualizer's own imagery is searched over. Searched for by place, adjusted by dragging the box, or taken from a campaign in the project. Zoom out past it and the viewer says so and offers the way back
- **Opening at a scale worth looking at** - an area can be a whole country, and framing one in full puts a Sentinel-2 mosaic a few pixels across. So the opening view never zooms out past the source's own working zoom (`default_zoom`, about 5 km across the map at the usual value): a large area opens centred on itself rather than in full
- **Finding a place** - the viewer's panel carries the same location search the annotator's minimap has, and jumping to a result obeys the same floor
- **Imagery, two ways** - set up here from a STAC catalog or Planet with the same wizard a campaign's imagery uses, registered for this visualizer alone; or picked from what the project's campaigns already registered and reused as it stands. Both are explained in the editor, because they are not the same thing
- **One place in time** - the date slider anchors to the date the viewer chose, not to the step it landed on, so switching between a source's cadences and back returns to where it was instead of drifting a period earlier each time
- **Flat timelines, at the cadences the source actually holds** - a source is offered as one dated list, or as two when its covers are demonstrably a coarser record than its slices: monthly composites over weekly acquisitions become "Sentinel-2 monthly" and "Sentinel-2 weekly" rather than one list with the monthlies thrown away. Covers at the same cadence as their slices are a rendering choice rather than a second record, so those stay one list
- **Layer panel** - pick the imagery source and its visualization, toggle overlays, set their opacity, and edit a prediction overlay's colormap and range in place (the same legend the annotator uses). Viewer-side colour edits are never saved back
- **Overlays, two ways too** - prediction rasters (COG) and vector layers (PMTiles) are either set up here, in the same two editors a campaign uses, or picked from what its campaigns already registered. One set up here joins the map the moment it is created, and leaves when it is deleted; the pick list only governs the ones borrowed from a campaign
- **Base maps** - configured the way a campaign's are, in the same editor, and offered in the viewer's panel. A visualizer that configures none falls back to a keyless CARTO light backdrop, so the map is never bare
- **Publishing** - `Anyone with the link` makes the slug openable with no account, independent of the project's own visibility; otherwise it stays a working preview for people who can already open the project
- **Publishing what is not open data** - a source behind a provider key, or a layer reading internal storage, is served with the organization's own credentials. The editor names those layers as soon as the publish toggle goes on and asks for an explicit confirm before saving, because anonymous traffic then spends that quota and reaches imagery the licence may not allow redistributing
- **Feedback** - anyone signed in can mark a box on a published map and say what it should be. Where the layer they are commenting on is drawn from a fixed set of classes, the form offers those classes, so the remark is a correction rather than prose; otherwise a note does the work. The layer name and class are snapshotted beside their ids, because a legend can be recoloured and a layer removed while the remark still has to read. Project admins read and delete feedback from the visualizer list
- **Tile access** - a published visualizer mints its own tiler cookie scoped to exactly what it draws from: the campaigns behind its linked layers, plus its own scope for imagery it registered itself. A visitor with no account can fetch those tiles and nothing else

## Tile Serving

Tile providers, selected automatically per visualization:

- **MPC direct** - fast, for first-valid compositing on MPC collections
- **Self-hosted TiTiler** - for advanced compositing, masking, non-MPC catalogs; multiple tilers can be registered, allow-listed per organization
- **XYZ** - direct tile URL passthrough for custom tile servers (this is what Planet basemaps are)
- **Backend key proxy** - for API-key providers; the key is decrypted server-side

See [tile-serving.md](tile-serving.md) and [tilers.md](tilers.md) for details.

## Annotation

Hotkey & Shortcut drive. Complete annotation process can be done without using a mouse.

### Drawing Tools

- Point, polygon, and line drawing
- Edit mode for modifying existing geometries
- Pan/navigate mode
- Explore tools are icons with names and shortcuts on hover. The main map shows drawing guidance in Pan and selection guidance in Edit.

### Labels

- Custom label definitions with name and geometry type constraint (colors are auto-derived per label)
- Number keys for quick label selection (two-digit input buffered for lists longer than 9)
- Confidence scoring per annotation
- Comments/remarks field. In Explore, select a drawn shape with Pan or Edit, enter its comment, and choose **Save changes**.
- Annotations can be flagged for review (`F`) with a flag comment, filterable in review

### Undo and Redo

- In Explore mode, buttons in the main map header and `Ctrl/Cmd+Z` undo saved labelling actions; `Ctrl/Cmd+Shift+Z` or `Ctrl+Y` redo them. Text inputs keep their native undo behavior. Task mode has no undo/redo controls or history recording.
- Covers drawn shapes, geometry and detail edits, imagery notes, and bulk labelling or deletion in Explore. A bulk request is one action.
- History keeps the last 100 actions while the annotation page stays open, for up to 24 hours. Leaving the page clears it, and a new saved action clears redo.
- Undo restores original annotation IDs, authorship, answers and task status. It refuses to overwrite annotations changed since the action and checks current permissions.

### Shared Annotation View

- Saved annotations are drawn from backend-rendered vector tiles, so a campaign with hundreds of thousands of them loads the same way a small one does (nothing is drawn below zoom 9)
- Writes made while the page is open are drawn over the tiles right away. The page refreshes tiles when the overlay grows large or the server truncates a poll.
- Other annotators' creates, edits and deletions are picked up every 5 seconds and drawn the same way, with a dot marking what arrived while you were working
- Clicking a shape opens it for reading (pan) or with vertex handles (edit); Shift+drag box-selects for bulk delete. Who may touch somebody else's annotation is the campaign's labelling policy
- If someone changes an annotation after you open it, the server rejects your edit or deletion instead of overwriting their work. Reload to review the latest version before retrying.

See [annotation-tiles.md](annotation-tiles.md) for details.

### Imagery Notes

- A note can be attached to one imagery slice, alongside the annotation's own comment: double-click an imagery window, use the comment button in any map header, or `Shift+C` for what the main map is showing
- Slices carrying a note are marked in the slice pickers and by a filled comment icon in the header
- Notes ride on the annotation: they save with it, come back when the task is reopened, and snapshot the source and dates so they stay readable if the imagery is re-registered
- The reviewer list shows them under the annotation's comment, each labelled with its imagery; export adds a `stacnotator_slice_comments` column

### Custom Forms

- Optional per-campaign form fields configured at creation, answered per annotation alongside the label
- Field types: category, multi category, number (int/float, optional min/max/step, slider rendering), short/long text, date, date range, timeline
- Each option of a timeline is marked as a period, or as a single date when the form editor sets it so. On the time series a drag offers the period options and a click the single-date ones; the server rejects a period of one day and a single date spanning more. A date range field is never a single date
- Each field has a title, optional description (shown on hover of a "?" icon), and a required flag
- Required fields block submission while a label is selected; skipping stays ungated
- Hotkeys: Tab/Shift+Tab cycle fields, number keys toggle options or focus the active input, Esc leaves the field
- Explore reveals the fields only after a geometry is drawn: the label list is replaced by the questions catalog for that shape, committed by drawing the next shape, Enter, or the Save button; Esc or the x close the draft, committing it when all required fields are answered and discarding it otherwise. Campaigns without fields keep the instant-save draw. Edit mode can change an annotation's answers and its label (same geometry type)
- The form editor sets up **dated questions** (timeline, date, date range) in a section of their own, apart from the questions answered in the controls: these are the ones that get a lane on the time series. A field's type changes only within its section
- A **timeline** field holds dates and periods along time, each given one of the field's options. Either the annotator marks them (green-up, peak, harvest; the segments of a disturbance history), or the campaign fixes the periods (2020, 2021, 2022) and each takes one answer; a required timeline with fixed periods needs every period answered. Once answered, a field's saved periods cannot be removed or redated
- In the controls a timeline is one summary line ("3 marked", "2 of 3 periods answered") that opens to edit by hand; it is answered in its lane under the time series (see Time Series), and starts open in a campaign without a chart
- Export adds one column per field (`stacnotator_field_<slug>`); multi category values join into one cell; a timeline is written as `start/end: Option; date: Option`; GeoJSON export carries raw values for lossless re-import

### Navigation

- Keyboard-driven workflow: submit, skip, next/previous task
- Slice cycling (A/D), collection cycling (Shift+A/Shift+D), imagery source cycling incl. basemaps (I), visualization switching (Shift+I), visualization editor (K), view switching (U), vector layer toggle/cycle (V/Shift+V)
- Crosshair for task location with configurable color per source
- Sample extent polygon display
- Location search in the minimap (Photon geocoder); guided tour auto-shown on first established-workspace open (deferred while an admin creates the first view)

### Empty Tile Detection

- Tiles returning 204 show diagonal hatching pattern
- Slices empty at the crosshair position auto-skip during navigation
- Empty slices remain manually selectable from dropdown
- Per-view empty state tracking

### Prefetching

- Background prefetching of cover slices for upcoming tasks
- Priority-based: current task's other collections → next task → task after next
- Scoped to active view only, pauses during active loading
- User-selectable preload tier (off/conservative/balanced/heavy) with automatic network/mobile detection

## Time Series

- **Dated questions are answered on the chart.** Every date, date range and timeline field of the form gets a lane under the plot, on the plot's own time axis, showing what it holds. Marks of a timeline that share days are stacked in rows, so none hides another. The lanes and the form in the controls show the same answers, so either can be used
- **Drawing on the plot.** Clicking a lane selects it: its marks are then shown over the plot as plain tinted columns (their names stay in the lane). The chart itself always behaves the same - a click shows the imagery of that date, a drag pans, Ctrl+wheel zooms - and holding **Shift** draws on the selected lane: Shift+click sets a date and Shift+drag a period. A timeline asks for the mark's option in a menu, a Shift+click on a mark it already holds changes its option or removes it, and dragging the grip at the top of a mark's edge adjusts it. A Shift+press right at a mark's edge starts the next mark on that same date, so consecutive segments join without a gap. While Shift is held, a line with its date follows the pointer and shows where the mark would land, snapping included. A timeline with fixed periods shows them on the plot as alternately shaded cells, the one under the pointer named, and a Shift+click on one answers it. N and Shift+N step to the next and previous lane (past the last one, none is selected); Esc or another click on the lane releases it. The selected lane is kept from task to task. The chart's info button explains these gestures, and the guided tour covers them in its time series step
- The lanes scroll when the panel is too short for all of them. **Pick the lane from a menu** in the chart options replaces them with one menu under the plot that picks the lane to answer, for layouts where the time series panel is kept small
- Marks snap to the dates of the nearest imagery (default), to the nearest observation of the chart, or to any day (**Snap marks to** in the chart options). Placing a mark leaves the imagery where it is. A mark is saved as plain dates when it is placed, so switching imagery source afterwards does not move it. Pointing at a mark shows its span on the plot. **Hide dated questions in controls** in the same options leaves these fields out of the controls form, since their lanes answer them; required ones are still checked on submit. In Explore the lanes answer for the shape being drafted or edited
- Three sources via Google Earth Engine: Sentinel-2 (10 m, CloudScore+ and SCL masking), Landsat 5/7/8/9 merged into one 30 m record back to 1984 (QA_PIXEL masking), and MODIS MOD09Q1 (250 m, 8-day)
- Eight spectral indices, each scoped to the sources carrying the bands it needs: NDVI, EVI2, GCVI, NDMI, TCW (tasseled cap wetness, Crist 1985), NBR, MNDWI, and NDRE (Sentinel-2 only, red edge). Every choice carries a hover showing the exact formula, rendered from the callable that computes it so the two cannot disagree
- Custom indices: "+ Custom index..." in a series' index dropdown defines one inline, a name, a formula over the bands its source offers (Sentinel-2: `blue green red rededge1 rededge2 rededge3 nir nir08 swir1 swir2`; Landsat 5-9: `blue green red nir swir1 swir2`; MODIS: `red nir`) with `+ - * / **` and `sqrt abs log exp min max`, and the chart range. The formula is stored on the series, parsed against a whitelist and never run as code, and is per-pixel arithmetic only, so it costs Earth Engine what a built-in index does. It is previewed as you type, and formulas a campaign already uses on a source are offered again there
- Charts scale to the index rather than a fixed 0-1 axis, and give a differently scaled index (GCVI against NDVI, say) its own right-hand axis coloured to match its line; beyond two scales the ranges are grouped so only genuine outliers move across
- Polygon and multipolygon tasks automatically load zonal time series over their actual geometry, including holes. Point tasks still sample a point, not the displayed sample-extent square. Task prefetching and headless task charts use the same geometry.
- The time-series probe offers **Point**, **Draw polygon**, and **Select saved** modes. Drawing creates only a temporary probe, not an annotation; selecting reads a saved polygon annotation's full geometry from the server, not its clipped map tile. The two gestures never run together. A click replaces the active probe and Shift+click adds another, up to six (a drawn polygon is added when Shift is held as it is finished).
- Each series returns one value per observed UTC day, dated at midnight UTC. Points use the median of the day's clear index readings. For polygons, Earth Engine computes that median at each pixel, then averages the pixels over the polygon at the source resolution. Overlapping scenes contribute only once per pixel. Missing areas are not filled. When no clear data exists anywhere in the requested location, the same calculation uses all valid readings and flags the day as cloudy. Days without valid readings are omitted. MODIS retains its 8-day composite cadence.
- Polygon requests accept at most 50 km², 15,000 vertices and 10 parts. For more than 15,000 vertices, the chart samples an interior point of the largest polygon part and labels the result as a point sample. Area measurement follows straight longitude/latitude edges and subtracts holes independently of ring winding. Earth Engine reductions keep the source resolution (`bestEffort` is off); oversized or invalid zonal requests fail explicitly. The point GET remains available; polygons use POST on the same `/campaigns/{campaign_id}/timeseries/{timeseries_id}/data` path with a GeoJSON `geometry` body.
- Requests spanning more than 180° of longitude are rejected to avoid ambiguous antimeridian geometry. Date windows include the entire selected final month.
- Charts place observations and imagery slices by elapsed time. Clicking a point selects imagery for its observation time; clicking between points uses the date under the pointer and ignores hidden sensors.
- **Remove cloudy** hides days flagged cloudy. Optional Savitzky-Golay smoothing fits a local polynomial to each line's own observation days after cloud filtering, without filling gaps with readings from other lines.
- Configurable per campaign; series are grouped into named canvas windows, which can be renamed without moving them on anyone's canvas

## Embeddings & Similarity

- AlphaEarth satellite embeddings (64-D vectors via Google Earth Engine)
- KNN-based label validation (k=5, cosine distance)
- Flags mismatches between annotation label and nearest neighbors
- Configurable embedding year per campaign

## Review & Quality Assurance

- **Task Mode Review** - per-task annotation overview, filtering, statistics. Multiple annotators per task possible.
- **Explore Review** - annotation distribution map, location-based browsing
- **Inter-Annotator Agreement** - Krippendorff's alpha and pairwise agreement compare classification labels only. Drawing campaigns show counts and timing, not agreement scores.
- Authoritative reviewer role (project-scoped) for validation: disagreement can be resolved by an authoritative label (which alone completes the task) or by the users changing their labels to agreement.
- **Merge on agreement** - CSV and GeoJSON combine comments from answered rows and average confidence only over the answers that determine the result. The lowest-ID annotation among those answers supplies geometry, form values and any saved imagery metadata. Tasks with no counting answer keep separate rows. Classification submissions do not attribute the decision to the last visible image; use slice notes for specific observations.

## User Management

- Authentication: Firebase (multi-user) or local mode (single-user, no setup required)
- Platform roles: `user` and `admin`; access control otherwise runs through organizations and projects (see above)
- Navigation: the sidebar lists the current project's sections (Campaigns, Visualizers, Members, Project settings) and, inside a campaign, its pages (Overview, Annotate, Tasks, Annotations, Agents, Campaign settings), showing only what the viewer's role allows. The account menu at the bottom switches organization and opens Account settings or Organization settings; platform admins get a separate Platform admin page
- Project-scoped membership with per-member admin and authoritative-reviewer flags, applying to every campaign in the project
- Organization approval by platform admins; email invites pre-authorize signups
- Firebase mode: signup with email+pw (requires email validation) or via GoogleAuth
- Terms of Service acceptance: the version accepted is stored per user, and a full-page gate blocks the app until the version in force (`TERMS_VERSION` in `backend/src/auth/constants.py`) is accepted - bumping it makes everyone accept again
- Research data sharing: a campaign admin can allow the annotations created in their campaign to be published as open research data, always without annotator names. Off by default, set under Campaign Settings > General, and covered by the Terms of Service
- Interface language: English or Spanish, picked from the browser and switchable in Settings or on the sign-in card (remembered per browser)
- Recent campaigns: Home lists the last three campaigns opened, remembered per browser and account

## Updates & Announcements

- What's new: release notes ship with the frontend (`frontend/src/features/updates/entries.ts`, texts in the `updates` locale files, optional captioned screenshots and a list of smaller changes per entry). The first time someone opens the app after a release, a dialog shows the entries they have not seen until they click "Got it"; it does not open on the annotation page. All entries stay listed under What's new, which is linked from Help & guides. What was seen is remembered per browser
- Announcements: platform admins write them under Platform admin > Announcements (message, information or warning, optional start and end time). A live announcement shows as a banner at the top of every page to everyone signed in, until that person closes it

## Task Management

- CSV upload (id, lon, lat)
- GeoJSON upload (Point, Polygon, MultiPolygon); GeoJSON annotation import into existing campaigns
- Sampling design: random sampling or systematic grid sampling (points a fixed distance apart, with a seeded random offset) within a region or the campaign bounding box
- Region upload: shapefile (.zip) or GeoJSON with automatic CRS conversion
- Task sets: named task groups per campaign with stats; generation, assignment, and annotation can be scoped to a set
- Task assignment strategies: distribute evenly, fixed number per user, or explicit per-task; a task can have multiple assignees (redundant labeling), plus reviewer assignments (per task or percentage-based)
- Assignment CSV export/import (round-trips assignees + reviewers by username)
- Soft claims: opening an unassigned task takes a 30-minute lease on it, one per user per campaign (enforced by the database). Claimed tasks are kept out of everyone else's unassigned pool so two people do not label the same point, but the lease is advisory: reach one deliberately and you can still label it, and it never changes who the labelling policy allows
- Working the unassigned pool: Next and submitting walk your own filtered list. Free tasks on the way are claimed through the server, which claims the first of the free tasks ahead that nobody else holds in one transaction, so annotators sharing a campaign are handed different tasks rather than colliding, and Next never lands on a task your filter does not show. It wraps at the end of the list

## Campaign Settings

Post-creation editing via the settings page (three tabs):

- General: name, guide markdown, bounding box, sample extent, labels, custom form fields, labelling access, embedding year, danger zone
- Imagery: source display settings, visualization params, source refresh (renew Planetary Computer searches and re-ingest hosted imagery), add/remove visualizations, and independently reopening any saved temporal generator to regenerate its series (unrelated/manual collections are preserved by default after an explicit choice)
- Time Series: add/remove configurations

Tasks (upload, generate, assign, move between sets, delete) live on the campaign's separate Tasks page; members and roles are managed in the project settings. Project visibility is a project attribute, not a campaign one. Deleting tasks takes each annotator's answer to them along; a labelled answer stays as a shape of its own unless the admin chooses to delete the annotations too, which also removes the shapes drawn for a draw task.

## Python SDK (Active Learning)

`sdk/` ships `stacnotator-sdk`, a notebook-first Python library (`import stacnotator`):

- **Browser-based login** - `stacnotator.login(url)` opens the app's `/sdk-auth` page, which hands a refresh token to a loopback-only local callback; no passwords in code. Local-auth backends are detected and need no login.
- **`campaign.get_samples()`** - all labeled annotations as a DataFrame (lat/lon for points, unchanged GeoJSON geometry for everything else, resolved label names).
- **`campaign.update_samples(train, exclude=test)`** - refreshes training samples from the current export, excluding held-out annotations and tasks. User-added columns survive for unchanged geometry and label IDs.
- **`campaign.register_overlay(cog_url, ...)`** - registers a COG (e.g. model predictions) as an overlay layer, with auto-numbered names and an optional `mlops_link` (e.g. MLflow experiment).
- Also: `upload_tasks()`, `register_vector_overlay()`, `overlays`/`vector_overlays`/`task_sets` listings, and conversion helpers (`to_cog`, `array_to_cog`, `merge_to_cog`, `to_pmtiles`).

See `sdk/README.md` for the full API and active-learning loop examples.

## Agentic Labelling

Models can label task campaigns as annotators of their own:

- **Agents are annotators** - registering one creates a user owned by the signed-in account, adds it to the project and assigns it the number of free tasks it asks for. Its labels, skips, statistics and review rows are ordinary annotations.
- **Views the agent chooses** - per task an agent asks for packed images: a grid of cells, each a slice (with a visualization), a basemap or a time series chart, at a zoom and cell size it picks. Each image comes with metadata per cell (source, dates, zoom, meters per pixel, time series values).
- **Probing time series** - like the timeseries tool on the annotation page, an agent clicks up to 6 places on an image it was shown and gets their time series charted beside the task's, with each place marked on the map so it can check where it clicked.
- **Drawn in the browser** - the MCP server runs a headless browser page per agent that draws views with the same tiles and layers as the annotation page and returns the images directly. The server never renders or stores imagery.
- **Guide and first look first** - before labelling, the skill shows the campaign's guide and saves one the user gives (`set_campaign_guide`), then plans each agent's default views from it: the dates and visualizations that separate the labels, the helpful time series, and a basemap only as a small close-up.
- **Prerendering** - an agent's default views are drawn ahead for its next two tasks, so a steady workflow gets its bundle without waiting.
- **Agents page** - `.../campaigns/<id>/agents` lists the owner's agents with their progress, lets an agent take over its siblings' queued work, and frees unfinished tasks.
- **Plugin for Claude Code, Codex and GitHub Copilot CLI** - adding the `RAAPID-ORG/stacnotator` marketplace and installing `stacnotator` installs the MCP server (`stacnotator-mcp`, run through uvx) and the skill that teaches an agent (or a team of subagents) how to look at a point step by step and label it.
- **Campaign setup by agents** - the same MCP server creates a campaign (area, labels, guide, Planetary Computer imagery or Planet basemaps through an organization key the user picks, with every window, slice and cover spelled out, basemaps, time series), adds tasks from GeoJSON or sampling, edits an existing campaign's settings and imagery, and previews the first tasks once imagery is registered. Each of `create_campaign`, `add_tasks`, `edit_campaign` and `edit_imagery` is offered only when the user grants it with `STACNOTATOR_MCP_ALLOW`. The agent asks for the area, period and labels rather than assuming them, and changes nothing until the user accepts the full proposal in the chat. Imagery is built with the campaign wizard's own presets and collection builder.
- **Labelling through a model API** - `stacnotator-label` in the SDK runs the agents with a model API instead of a coding agent (OpenAI Responses API: OpenAI, Azure OpenAI, Azure AI Foundry), one conversation per task, with the labelling rules from an instructions file. The model submits through the same `submit_label` and `skip_task` tools, so the backend's checks apply and their errors go back to it.

See `docs/agentic-labelling.md` for setup and how it works.

## Background Processing

Campaign creation kicks off async background threads for:

- **Mosaic registration** - registers each STAC search a slice is missing on MPC or a hosted tiler; tile URLs are derived from those mosaics when read
- **Embedding computation** - Earth Engine calls for satellite embeddings

Both run independently with status tracking (`registering` → `ready`/`failed`), each keeping its own errors. Annotation access is blocked until completion (campaign admins can still enter edit mode via "Set up layout anyway" to author views and layout). Errors are stored and displayed in settings. A published visualizer polls while its own imagery registers.

## Deployment

- Azure Container Apps (backend, tiler) + Static Web App (frontend)
- Self-managed via `deployment/azure/deploy.sh` - creates apps, identities, RBAC, secrets
- PostgreSQL with private endpoint for security
- Infrastructure shell (RG, KV, ACR, CAE) managed by Terraform
- Per-project resource group isolation with Contributor RBAC
