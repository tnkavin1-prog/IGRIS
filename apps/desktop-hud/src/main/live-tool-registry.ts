/** The advertised Live schema and runtime validation share one declaration source. */
interface ToolSchema {
  type: 'OBJECT' | 'ARRAY' | 'STRING' | 'INTEGER' | 'NUMBER' | 'BOOLEAN';
  properties?: Record<string, ToolSchema>;
  required?: string[];
  items?: ToolSchema;
  enum?: string[];
  description?: string;
}
interface ToolDeclaration {
  name: string;
  description: string;
  behavior?: string;
  parameters?: ToolSchema;
}
export const LIVE_TOOL_DECLARATIONS: ToolDeclaration[] = [
  {
    name: 'teach_interactive_3d',
    behavior: 'NON_BLOCKING',
    description:
      'Prepare an interactive rotatable 3D educational scene only when the user explicitly requests interactive 3D. Do not substitute this for SVG or photos. JSON data only; no code, URLs or assets.',
    parameters: {
      type: 'OBJECT',
      properties: {
        scene_json: {
          type: 'STRING',
          description:
            'JSON {title,description?,objects:[{kind:box|sphere|cylinder|cone|torus|mesh,position:[x,y,z],size:[width,height,depth],color:"#RRGGBB",rotation?:[degreesX,degreesY,degreesZ],label?:string,vertices?:[[x,y,z],...],triangles?:[[index,index,index],...]}]}. Max 40 objects. Position ±100, positive size .05–40. Mesh vertices normalized to ±1, max 1024 vertices/2048 triangles per mesh. Geometry should be accurate; do not invent specified dimensions.',
        },
      },
      required: ['scene_json'],
    },
  },
  {
    name: 'review_self_source',
    description:
      'Review a user-reported defect or requested appearance change in IGRIS itself, including sharp HUD corners. Requests native user consent before reviewing source and performing bounded isolated candidate checks; never applies or deploys generated code.',
    parameters: {
      type: 'OBJECT',
      properties: { summary: { type: 'STRING' } },
      required: ['summary'],
    },
  },
  {
    name: 'repair_self_runtime',
    description:
      'Diagnose and recover a hidden or minimized IGRIS HUD using a fixed local routine and a native user confirmation. Never edits source. Call only for explicit user-requested HUD repair.',
    parameters: {
      type: 'OBJECT',
      properties: { summary: { type: 'STRING' } },
      required: ['summary'],
    },
  },
  {
    name: 'diagnose_self',
    description:
      'Collect local diagnostic evidence for a user-reported IGRIS fault. Does not edit or deploy code. Use only when the user asks to diagnose or repair IGRIS itself.',
    parameters: {
      type: 'OBJECT',
      properties: {
        summary: { type: 'STRING', description: 'Short symptom summary without secrets' },
      },
      required: ['summary'],
    },
  },
  {
    name: 'web_image_search',
    description:
      'Retrieve and display real public web images in the HUD with original source attribution. Use only when the user requests an image; no browser required.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Concise subject name' },
        limit: { type: 'INTEGER', description: 'Number of images (1 to 3)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'web_search',
    // The answer depends on the result. An asynchronous call can end the turn before it arrives.
    behavior: 'BLOCKING',
    description:
      'Searches the live web from inside the HUD and returns headlines, article evidence when available, publishers and URLs. Use this FIRST for current affairs, today news, breaking events, prices, scores, weather, or any question that depends on recent facts. It does not open a browser or move the mouse.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description:
            'What to look up, as a search query. Include the topic and any place or entity (for example "Quad summit Manila 2026" or "today top news India").',
        },
        news: {
          type: 'BOOLEAN',
          description:
            'True to search news sources only. Leave unset to let the runtime decide from the query.',
        },
        limit: {
          type: 'INTEGER',
          description: 'How many results to return (default 8, max 12).',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'teach_visual_blackboard',
    behavior: 'NON_BLOCKING',
    description:
      'Generate a high-quality validated SVG using the dedicated Gemini text illustration engine, with a teaching lesson and formula when relevant.',
    parameters: {
      type: 'OBJECT',
      properties: {
        title: { type: 'STRING', description: 'Title of the lesson or theorem' },
        topic: {
          type: 'STRING',
          description: 'Academic subject domain (e.g. Geometry, Calculus, Physics)',
        },
        diagram_type: {
          type: 'STRING',
          enum: ['geometry', 'graph', 'formula', 'mensuration', 'flowchart', 'chalk_sketch'],
          description: 'Type of diagram being illustrated',
        },
        latex_formula: {
          type: 'STRING',
          description: 'Core LaTeX mathematical formulas',
        },
        design_request: {
          type: 'STRING',
          description:
            'Full visual brief: exact subject, requested details, spatial layout, dimensions, labels, language, depth and style. Preserve user intent.',
        },
        scene_spec: {
          type: 'STRING',
          description:
            'Optional JSON scene {elements:[...]}; no executable code. Kinds rect{x,y,w,h}, ellipse{x,y,rx,ry}, circle{x,y,r}, line{x,y,x2,y2,arrow,dashed}, polygon/polyline{points:[[x,y],...]}, path{d,closed}, text{x,y,text,size,align,bold}. Optional tone/stroke blue,teal,amber,violet,rose,green,white,muted. Use 960×640, title area y<130. Plan accurate labels and avoid overlaps. For a single simple geometric shape omit scene_spec.',
        },
        svg_markup: {
          type: 'STRING',
          description:
            'Optional complete standalone SVG for advanced subjects, safe XML with viewBox, gradients, precise geometry, no scripts, external links or CSS style blocks. Use only when a local scene is insufficient.',
        },
        steps: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Sequential step-by-step proof or explanation steps',
        },
        teaching_narration: {
          type: 'STRING',
          description: 'Intuitive insight and commentary',
        },
      },
      required: ['title', 'design_request'],
    },
  },
  {
    name: 'find_text_on_screen',
    behavior: 'NON_BLOCKING',
    description:
      'Searches the user desktop screen, active application windows, and UI controls for a text label or button text, returning precise click coordinates (x, y) and bounding box without guessing.',
    parameters: {
      type: 'OBJECT',
      properties: {
        text: {
          type: 'STRING',
          description:
            'The exact or partial text label to locate on screen (e.g. "Save", "File", "Submit", window title)',
        },
        window_title: {
          type: 'STRING',
          description: 'Optional window title or application name to restrict search to',
        },
        click: {
          type: 'BOOLEAN',
          description: 'If true, automatically moves the mouse and clicks the located text element',
        },
        exact: {
          type: 'BOOLEAN',
          description: 'If true, requires exact string match rather than substring match',
        },
        case_sensitive: {
          type: 'BOOLEAN',
          description: 'If true, enforces case-sensitive comparison',
        },
        max_results: {
          type: 'INTEGER',
          description: 'Maximum number of candidate matches to return (default 10)',
        },
      },
      required: ['text'],
    },
  },
  {
    name: 'chrome_page_pointer',
    description:
      'Operate the actual visible Chrome tab without a debugging connection. For a named item call move, click or drag directly with name and optional page title; the controller inspects and binds the live page internally. For drag set destination. Use inspect to discover labels when necessary. Inspect afterward for the requested result.',
    parameters: {
      type: 'OBJECT',
      properties: {
        window_title: { type: 'STRING' },
        action: { type: 'STRING', enum: ['inspect', 'move', 'click', 'drag'] },
        name: { type: 'STRING' },
        destination: { type: 'STRING' },
      },
      required: ['action'],
    },
  },
  {
    name: 'chrome_profile_picker',
    description:
      'Inspect Chrome profile picker buttons by omitting label. Select a profile by its exact observed button label. If spoken names could identify multiple profiles, ask which one. Do not use screenshots or shell commands to select profiles.',
    parameters: { type: 'OBJECT', properties: { label: { type: 'STRING' } } },
  },
  {
    name: 'semantic_rename_google_doc',
    description:
      'Rename an already-open Google Docs document through Windows Accessibility, not mouse coordinates. Supply the exact current document title (without Chrome suffix) and desired new title. Verifies the same document URL identity and new title; if unverified do not retry through click/type or navigation.',
    parameters: {
      type: 'OBJECT',
      properties: { old_title: { type: 'STRING' }, new_title: { type: 'STRING' } },
      required: ['old_title', 'new_title'],
    },
  },
  {
    name: 'semantic_invoke',
    description:
      'Invoke one uniquely named native accessibility control in an exact visible window, and verify that an expected named control appears in the same window identity. No coordinate or keyboard fallback.',
    parameters: {
      type: 'OBJECT',
      properties: {
        window_title: { type: 'STRING' },
        control_name: { type: 'STRING' },
        expected_window_title: { type: 'STRING' },
        expected_control_name: { type: 'STRING' },
      },
      required: ['window_title', 'control_name', 'expected_window_title', 'expected_control_name'],
    },
  },
  {
    name: 'browser_semantic_action',
    description:
      'Act on one unique visible DOM control in an explicitly identified Chrome CDP tab and exact URL. Supply observed old text/value and a different expected visible postcondition. Does not use XY or global typing. Only same-page click/fill.',
    parameters: {
      type: 'OBJECT',
      properties: {
        tabId: { type: 'STRING' },
        url: { type: 'STRING' },
        selector: { type: 'STRING' },
        action: { type: 'STRING', enum: ['click', 'fill'] },
        oldValue: { type: 'STRING' },
        newValue: { type: 'STRING' },
        postSelector: { type: 'STRING' },
        postValue: { type: 'STRING' },
      },
      required: ['tabId', 'url', 'selector', 'action', 'oldValue', 'postSelector', 'postValue'],
    },
  },
  {
    name: 'semantic_set_field',
    description:
      'Set an exact named editable control in one exact visible application window using UI Automation ValuePattern. Requires observed current value; returns readback of field only, not a saved/submitted application result. Browser chrome/address bar is excluded.',
    parameters: {
      type: 'OBJECT',
      properties: {
        window_title: { type: 'STRING' },
        control_name: { type: 'STRING' },
        old_value: { type: 'STRING' },
        new_value: { type: 'STRING' },
      },
      required: ['window_title', 'control_name', 'old_value', 'new_value'],
    },
  },
  {
    name: 'computer_uia_find',
    behavior: 'NON_BLOCKING',
    description:
      'Finds native Windows controls through UI Automation and returns semantic names, control types, enabled state, and physical bounds.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'Control name or AutomationId; empty lists controls',
        },
        window_title: {
          type: 'STRING',
          description: 'Optional application window scope',
        },
      },
    },
  },
  {
    name: 'computer_uia_invoke',
    behavior: 'NON_BLOCKING',
    description:
      'Semantically invokes a native Windows button, checkbox, or selection item through UI Automation without coordinate clicking.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'Exact or partial control name or AutomationId',
        },
        window_title: {
          type: 'STRING',
          description: 'Optional application window scope',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'computer_uia_set_value',
    behavior: 'NON_BLOCKING',
    description:
      'Sets the value of a native Windows editable control through UI Automation and verifies the resulting value.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Control name or AutomationId' },
        value: { type: 'STRING', description: 'Value to set' },
        window_title: {
          type: 'STRING',
          description: 'Optional application window scope',
        },
      },
      required: ['query', 'value'],
    },
  },
  {
    name: 'computer_use_click',
    behavior: 'NON_BLOCKING',
    description:
      'Simulates a native OS mouse move and click at target coordinates (x, y) on the user desktop.',
    parameters: {
      type: 'OBJECT',
      properties: {
        x: { type: 'INTEGER', description: 'Screen X pixel coordinate' },
        y: { type: 'INTEGER', description: 'Screen Y pixel coordinate' },
        coordinate_space: {
          type: 'STRING',
          enum: ['frame', 'physical'],
          description:
            'Interpret x/y as most-recent-frame pixels (default) or physical desktop pixels',
        },
        button: {
          type: 'STRING',
          enum: ['left', 'right', 'middle'],
          description: 'Mouse button to click',
        },
        double: { type: 'BOOLEAN', description: 'Perform double click if true' },
        description: {
          type: 'STRING',
          description: 'What UI element or button is being clicked',
        },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'computer_use_mouse_move',
    behavior: 'NON_BLOCKING',
    description: 'Moves the native mouse cursor to coordinate (x, y) on screen.',
    parameters: {
      type: 'OBJECT',
      properties: {
        x: { type: 'INTEGER', description: 'Screen X pixel coordinate' },
        y: { type: 'INTEGER', description: 'Screen Y pixel coordinate' },
        coordinate_space: {
          type: 'STRING',
          enum: ['frame', 'physical'],
          description:
            'Interpret x/y as most-recent-frame pixels (default) or physical desktop pixels',
        },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'computer_use_mouse_move_smooth',
    behavior: 'NON_BLOCKING',
    description:
      'Moves the native mouse cursor to a target with eased human-like motion over a controlled duration.',
    parameters: {
      type: 'OBJECT',
      properties: {
        x: { type: 'INTEGER', description: 'Screen X pixel coordinate' },
        y: { type: 'INTEGER', description: 'Screen Y pixel coordinate' },
        coordinate_space: {
          type: 'STRING',
          enum: ['frame', 'physical'],
          description:
            'Interpret x/y as most-recent-frame pixels (default) or physical desktop pixels',
        },
        duration_ms: {
          type: 'INTEGER',
          description: 'Movement duration in milliseconds (default 250)',
        },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'computer_use_mouse_drag',
    behavior: 'NON_BLOCKING',
    description: 'Drags mouse cursor from (start_x, start_y) to (end_x, end_y).',
    parameters: {
      type: 'OBJECT',
      properties: {
        start_x: { type: 'INTEGER', description: 'Start X coordinate' },
        start_y: { type: 'INTEGER', description: 'Start Y coordinate' },
        end_x: { type: 'INTEGER', description: 'End X coordinate' },
        end_y: { type: 'INTEGER', description: 'End Y coordinate' },
        steps: { type: 'INTEGER', description: 'Interpolation steps (default 10)' },
        coordinate_space: {
          type: 'STRING',
          enum: ['frame', 'physical'],
          description:
            'Interpret start/end as most-recent-frame pixels (default) or physical desktop pixels',
        },
      },
      required: ['start_x', 'start_y', 'end_x', 'end_y'],
    },
  },
  {
    name: 'computer_use_horizontal_scroll',
    behavior: 'NON_BLOCKING',
    description: 'Scrolls the native mouse wheel horizontally at specific desktop coordinates.',
    parameters: {
      type: 'OBJECT',
      properties: {
        x: { type: 'INTEGER', description: 'Screen X pixel coordinate' },
        y: { type: 'INTEGER', description: 'Screen Y pixel coordinate' },
        coordinate_space: {
          type: 'STRING',
          enum: ['frame', 'physical'],
          description:
            'Interpret x/y as most-recent-frame pixels (default) or physical desktop pixels',
        },
        delta_x: {
          type: 'INTEGER',
          description: 'Horizontal wheel delta; positive right, negative left',
        },
      },
      required: ['x', 'y', 'delta_x'],
    },
  },
  {
    name: 'click_element_by_text',
    behavior: 'NON_BLOCKING',
    description:
      'Visually locates any button, link, menu item, or text label on screen and clicks it like a human.',
    parameters: {
      type: 'OBJECT',
      properties: {
        text: {
          type: 'STRING',
          description:
            'Exact text or button label to click (e.g. "CLOUD RESUME DOWNLOAD", "Next", "Submit", "Close")',
        },
      },
      required: ['text'],
    },
  },
  {
    name: 'press_key',
    behavior: 'NON_BLOCKING',
    description:
      'Presses a specific keyboard key directly (e.g. PageDown, PageUp, Enter, Escape, Tab, Space, Down, Up).',
    parameters: {
      type: 'OBJECT',
      properties: {
        key: {
          type: 'STRING',
          description: 'Key name to press (PageDown, PageUp, Enter, Escape, Tab, Space, Down, Up)',
        },
      },
      required: ['key'],
    },
  },
  {
    name: 'computer_use_type',
    behavior: 'NON_BLOCKING',
    description:
      'Types text into the currently active desktop window with optional Enter keystroke.',
    parameters: {
      type: 'OBJECT',
      properties: {
        text: { type: 'STRING', description: 'Text string to type' },
        press_enter: {
          type: 'BOOLEAN',
          description: 'Whether to press Enter key after typing',
        },
      },
      required: ['text'],
    },
  },
  {
    name: 'computer_use_hotkey',
    behavior: 'NON_BLOCKING',
    description:
      'Sends a native keyboard hotkey or chord combination (e.g. Win+R, Alt+Tab, Ctrl+C, Ctrl+V, Enter).',
    parameters: {
      type: 'OBJECT',
      properties: {
        keys: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Key chord components, e.g. ["Control", "c"] or ["Win", "r"]',
        },
      },
      required: ['keys'],
    },
  },
  {
    name: 'computer_use_key_state',
    behavior: 'NON_BLOCKING',
    description:
      'Holds or releases one native keyboard key for advanced modifier sequences. Always pair key-down with key-up; prefer computer_use_hotkey for ordinary shortcuts.',
    parameters: {
      type: 'OBJECT',
      properties: {
        key: {
          type: 'STRING',
          description: 'Key name such as Shift, Control, Alt, or Win',
        },
        down: {
          type: 'BOOLEAN',
          description: 'True to hold the key; false to release it',
        },
      },
      required: ['key', 'down'],
    },
  },
  {
    name: 'computer_use_screenshot',
    behavior: 'NON_BLOCKING',
    description:
      'Captures full desktop screen or a specific window and feeds it directly into your visual input stream.',
    parameters: {
      type: 'OBJECT',
      properties: {
        target: {
          type: 'STRING',
          enum: ['screen', 'window'],
          description: 'Capture full screen or specific window',
        },
        window_title: {
          type: 'STRING',
          description: 'Window title substring if target is window',
        },
        feed_to_vision: {
          type: 'BOOLEAN',
          description: 'Whether to push frame into Gemini multimodal vision (default true)',
        },
      },
    },
  },
  {
    name: 'launch_application',
    behavior: 'NON_BLOCKING',
    description:
      'Launches a desktop application (e.g. Notepad, Calculator, Word, Excel, File Explorer, Terminal, Chrome).',
    parameters: {
      type: 'OBJECT',
      properties: {
        app_name: {
          type: 'STRING',
          description:
            'Name or executable alias (notepad, calc, explorer, terminal, word, excel, chrome)',
        },
        arguments: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Command-line arguments',
        },
      },
      required: ['app_name'],
    },
  },
  {
    name: 'find_document',
    behavior: 'NON_BLOCKING',
    description:
      'Finds documents on this computer by name or file extension, for example "the PDF on my desktop" or "the report in Documents". Returns the matching paths with their folder, size and last-modified time.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description:
            'File name, part of a file name, or extension to look for (pdf, report, budget.xlsx)',
        },
        folder: {
          type: 'STRING',
          description:
            'Where to look: desktop, documents, downloads, pictures, or an absolute path. Defaults to desktop.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'open_document',
    behavior: 'NON_BLOCKING',
    description:
      'Opens a local document with its default application (PDF reader, Word, Excel) and verifies that a viewer window appeared. Use find_document first when the path is unknown.',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: {
          type: 'STRING',
          description: 'Absolute path of the document to open',
        },
        query: {
          type: 'STRING',
          description: 'Optional document name; used with folder to resolve the path automatically',
        },
        folder: {
          type: 'STRING',
          description: 'Folder to search when query is used. Defaults to desktop.',
        },
      },
    },
  },
  {
    name: 'analyze_video',
    behavior: 'NON_BLOCKING',
    description:
      'Probes a video file and extracts its key frames and audio track so the assistant can describe or reason about its content. The frames are sent to the vision model and the audio is written to a WAV file.',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: {
          type: 'STRING',
          description: 'Absolute path of the video file to analyse',
        },
        max_frames: {
          type: 'INTEGER',
          description: 'Maximum number of key frames to extract (default 6)',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'transcribe_audio',
    behavior: 'NON_BLOCKING',
    description:
      'Transcribes an audio file (WAV, MP3, M4A, OGG, FLAC) to text using the Gemini API. Use it for the audio track of a video or any recorded speech.',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: {
          type: 'STRING',
          description: 'Absolute path of the audio file to transcribe',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'read_document',
    behavior: 'NON_BLOCKING',
    description:
      'Reads the text of a local document (PDF, Word .docx, text file) so it can be summarised or searched. Use it instead of reading a PDF page by page from screenshots.',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: {
          type: 'STRING',
          description: 'Absolute path of the document to read',
        },
        max_pages: {
          type: 'INTEGER',
          description: 'Maximum number of pages to read (default 20)',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'switch_active_window',
    behavior: 'NON_BLOCKING',
    description: 'Switches foreground focus to a specified desktop window by title query.',
    parameters: {
      type: 'OBJECT',
      properties: {
        window_title: {
          type: 'STRING',
          description: 'Title or substring of window to focus',
        },
        maximize: {
          type: 'BOOLEAN',
          description: 'Set true to also maximize the window upon focusing',
        },
      },
      required: ['window_title'],
    },
  },
  {
    name: 'maximize_window',
    behavior: 'NON_BLOCKING',
    description:
      'Maximizes a desktop application window to fill the screen (e.g. Chrome, Word, Notepad, PDF, or active window).',
    parameters: {
      type: 'OBJECT',
      properties: {
        window_title: {
          type: 'STRING',
          description:
            'Window title or application name to maximize (e.g. "Chrome", "Notepad", or "active")',
        },
      },
    },
  },
  {
    name: 'minimize_window',
    behavior: 'NON_BLOCKING',
    description: 'Minimizes a desktop application window to the taskbar.',
    parameters: {
      type: 'OBJECT',
      properties: {
        window_title: {
          type: 'STRING',
          description: 'Window title or application name to minimize (default: active)',
        },
      },
    },
  },
  {
    name: 'restore_window',
    behavior: 'NON_BLOCKING',
    description: 'Restores a maximized or minimized window to its previous regular window size.',
    parameters: {
      type: 'OBJECT',
      properties: {
        window_title: {
          type: 'STRING',
          description: 'Window title or application name to restore',
        },
      },
    },
  },
  {
    name: 'close_window',
    behavior: 'NON_BLOCKING',
    description: 'Closes a specified application window.',
    parameters: {
      type: 'OBJECT',
      properties: {
        window_title: {
          type: 'STRING',
          description: 'Window title or application name to close',
        },
      },
    },
  },
  {
    name: 'mouse_scroll',
    behavior: 'NON_BLOCKING',
    description:
      'Performs a native hardware mouse scroll wheel action up or down on the active window or document (scrolls PDFs, Chrome, Word, code editors).',
    parameters: {
      type: 'OBJECT',
      properties: {
        direction: {
          type: 'STRING',
          enum: ['up', 'down'],
          description: 'Scroll direction',
        },
        amount: {
          type: 'INTEGER',
          description: 'Scroll distance in pixels (default: 450)',
        },
      },
      required: ['direction'],
    },
  },
  {
    name: 'run_system_command',
    behavior: 'NON_BLOCKING',
    description: 'Executes a system PowerShell or shell command with safety protections.',
    parameters: {
      type: 'OBJECT',
      properties: {
        command: {
          type: 'STRING',
          description: 'PowerShell / command line string to run',
        },
        explanation: {
          type: 'STRING',
          description: 'Rationale or user explanation for running this command',
        },
      },
      required: ['command'],
    },
  },
  {
    name: 'manage_browser_tabs',
    behavior: 'NON_BLOCKING',
    description:
      'Lists, opens, switches, closes, duplicates, reloads, or declutters Chrome browser tabs via DevTools Protocol.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: {
          type: 'STRING',
          enum: ['list', 'create', 'switch', 'close', 'duplicate', 'reload', 'close_duplicates'],
          description: 'Tab operation to perform',
        },
        url: { type: 'STRING', description: 'URL for new tab creation' },
        tab_id: {
          type: 'STRING',
          description: 'Target tab ID for switch, close, duplicate, or reload',
        },
        ignore_cache: {
          type: 'BOOLEAN',
          description: 'Bypass cache when reloading tab',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'search_tab_content',
    behavior: 'NON_BLOCKING',
    description:
      'Searches across all open Chrome tabs for text, keywords, or topics and returns matching tabs with text snippets.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'Search string or keyword to locate in open browser tabs',
        },
        case_sensitive: {
          type: 'BOOLEAN',
          description: 'Whether search should match exact case (default false)',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'close_duplicate_tabs',
    behavior: 'NON_BLOCKING',
    description:
      'Closes redundant duplicate Chrome tabs sharing identical URLs to declutter the browser.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'read_clipboard',
    behavior: 'NON_BLOCKING',
    description: 'Inspects and returns current text contents from the OS system clipboard.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'write_clipboard',
    behavior: 'NON_BLOCKING',
    description: 'Writes specified text, notes, or code to the OS system clipboard.',
    parameters: {
      type: 'OBJECT',
      properties: {
        text: {
          type: 'STRING',
          description: 'Text or code string to copy to the system clipboard',
        },
      },
      required: ['text'],
    },
  },
  {
    name: 'tile_windows',
    behavior: 'NON_BLOCKING',
    description:
      'Arranges and tiles desktop application windows into automated productivity layouts (side-by-side, maximize-target, grid-2x2).',
    parameters: {
      type: 'OBJECT',
      properties: {
        layout: {
          type: 'STRING',
          enum: ['side-by-side', 'maximize-target', 'grid-2x2'],
          description:
            'Target layout: "side-by-side" (Chrome left 50%, target app right 50%), "maximize-target" (focus & maximize target app), or "grid-2x2" (up to 4 windows in a 2x2 grid)',
        },
        target_app: {
          type: 'STRING',
          description:
            'Target application name or title for side-by-side or maximize-target (e.g. Word, Notepad, Calc, PDF, Chrome)',
        },
        window_titles: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Optional list of window titles or queries for grid-2x2 layout',
        },
        monitor_index: {
          type: 'INTEGER',
          description: 'Target monitor index (0 for primary display, 1 for secondary monitor)',
        },
      },
      required: ['layout'],
    },
  },
  {
    name: 'plan_autonomous_task',
    behavior: 'NON_BLOCKING',
    description:
      'Decomposes an autonomous multi-step workflow across apps and browser tabs and starts agentic execution.',
    parameters: {
      type: 'OBJECT',
      properties: {
        goal: {
          type: 'STRING',
          description: 'High-level objective to achieve autonomously',
        },
        steps: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              description: { type: 'STRING' },
              actionType: { type: 'STRING' },
              params: { type: 'OBJECT' },
            },
            required: ['description', 'actionType'],
          },
          description: 'Optional explicit sequence of steps',
        },
      },
      required: ['goal'],
    },
  },
  {
    name: 'get_desktop_state',
    behavior: 'NON_BLOCKING',
    description:
      'Retrieves comprehensive OS state: cursor coordinates, active window list, display metrics, and open Chrome tabs.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'capture_viewport',
    behavior: 'NON_BLOCKING',
    description: 'Captures a live screenshot of the user current active Chrome tab.',
    parameters: {
      type: 'OBJECT',
      properties: {
        reason: { type: 'STRING', description: 'Why the screenshot is needed' },
      },
    },
  },
  {
    name: 'open_youtube',
    behavior: 'NON_BLOCKING',
    description: 'Opens YouTube in Chrome, optionally searching for a topic.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Search query for YouTube' },
      },
    },
  },
  {
    name: 'navigate_to_url',
    behavior: 'NON_BLOCKING',
    description: 'Navigates the active Chrome tab to a target URL.',
    parameters: {
      type: 'OBJECT',
      properties: {
        url: { type: 'STRING', description: 'Absolute http or https URL' },
      },
      required: ['url'],
    },
  },
  {
    name: 'browser_open_tab',
    behavior: 'NON_BLOCKING',
    description:
      'Opens a new tab in Chrome and navigates to the given URL. Returns the new tab id and url.',
    parameters: {
      type: 'OBJECT',
      properties: {
        url: {
          type: 'STRING',
          description: 'Optional URL; omit it to open a blank tab.',
        },
      },
    },
  },
  {
    name: 'browser_read',
    behavior: 'NON_BLOCKING',
    description:
      'Inspect the active or specified Chrome tab. Returns tabId, URL, visible controls, selectors, title, headings and untrusted page text.',
    parameters: {
      type: 'OBJECT',
      properties: { tabId: { type: 'STRING' } },
    },
  },
  {
    name: 'browser_click',
    behavior: 'NON_BLOCKING',
    description:
      'Clicks an element in the active Chrome tab by CSS selector (e.g. "button#submit", "a.download-link", "input[type=text]").',
    parameters: {
      type: 'OBJECT',
      properties: {
        selector: {
          type: 'STRING',
          description: 'CSS selector of the element to click',
        },
      },
      required: ['selector'],
    },
  },
  {
    name: 'browser_fill_form',
    behavior: 'NON_BLOCKING',
    description:
      'Fill form fields in the controlled Chrome tab without submitting. Uses React-compatible setters. Checkbox values are "true" or "false"; select values are option values.',
    parameters: {
      type: 'OBJECT',
      properties: {
        tabId: { type: 'STRING' },
        fields: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              selector: { type: 'STRING' },
              value: { type: 'STRING' },
            },
            required: ['selector', 'value'],
          },
        },
      },
      required: ['fields'],
    },
  },
  {
    name: 'browser_upload_files',
    behavior: 'NON_BLOCKING',
    description:
      'Attach user-requested local files to a file input in the controlled Chrome tab. Do not upload secrets or unrelated files; this discloses file contents to that website.',
    parameters: {
      type: 'OBJECT',
      properties: {
        selector: { type: 'STRING' },
        tabId: { type: 'STRING' },
        files: {
          type: 'ARRAY',
          items: { type: 'STRING', description: 'Absolute path' },
        },
      },
      required: ['selector', 'files'],
    },
  },
  {
    name: 'browser_close_tab',
    behavior: 'NON_BLOCKING',
    description: 'Closes a Chrome tab by its tab id. If no id is given, closes the active tab.',
    parameters: {
      type: 'OBJECT',
      properties: {
        tab_id: {
          type: 'STRING',
          description: 'The Chrome tab id to close (optional, defaults to active tab)',
        },
      },
    },
  },
  {
    name: 'scroll_page',
    behavior: 'NON_BLOCKING',
    description: 'Scrolls the active window, document, PDF viewer, or webpage up or down.',
    parameters: {
      type: 'OBJECT',
      properties: {
        direction: { type: 'STRING', enum: ['up', 'down'] },
        amount: { type: 'INTEGER', description: 'Scroll distance in pixels' },
        target_app: {
          type: 'STRING',
          description: 'Application or window name to scroll (default: active window)',
        },
      },
      required: ['direction'],
    },
  },
  {
    name: 'read_page',
    behavior: 'NON_BLOCKING',
    description: 'Reads the text content, title, and headings from the active Chrome webpage.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'autonomous_goal',
    behavior: 'NON_BLOCKING',
    description:
      'Delegate one user goal to Gemini for up to 12 steps with bound Windows and browser controls. Requires project verification. No raw coordinates or repeated clicks. For a single known control use its specific tool directly.',
    parameters: {
      type: 'OBJECT',
      properties: {
        goal: {
          type: 'STRING',
          description:
            'High-level objective to achieve autonomously (e.g. "Open Blender, download a 3D scene from the web, add materials and shaders, position the camera, and render the scene")',
        },
        maxIterations: {
          type: 'INTEGER',
          description:
            'Maximum number of reasoning iterations before stopping (default: 30, maximum: 50)',
        },
      },
      required: ['goal'],
    },
  },
  {
    name: 'visual_goal',
    behavior: 'NON_BLOCKING',
    description:
      'Delegate one user goal to Gemini for up to 12 steps with bound Windows and browser controls. Requires project verification. No raw coordinates or repeated clicks. For a single known control use its specific tool directly.',
    parameters: {
      type: 'OBJECT',
      properties: {
        goal: {
          type: 'STRING',
          description:
            'High-level objective to achieve visibly (e.g. "Open Chrome, go to Google Docs, and rename the document to English")',
        },
        maxIterations: {
          type: 'INTEGER',
          description:
            'Maximum number of observe-plan-act-verify iterations before stopping (default: 30)',
        },
      },
      required: ['goal'],
    },
  },
  {
    name: 'open_blender',
    behavior: 'NON_BLOCKING',
    description:
      'Launches the actual Blender 3D GUI application window on Windows (not headless). Waits for Blender to fully load, then focuses the window so the agent can drive it with mouse and keyboard.',
    parameters: {
      type: 'OBJECT',
      properties: {
        blendFile: {
          type: 'STRING',
          description: 'Optional path to a .blend file to open immediately after launch',
        },
      },
    },
  },
  {
    name: 'download_scene',
    behavior: 'NON_BLOCKING',
    description:
      'Downloads a 3D scene, asset, or file from a URL into the IGRIS downloads folder. Used by the autonomous agent to fetch Blender scenes, reference images, and models from the web.',
    parameters: {
      type: 'OBJECT',
      properties: {
        url: {
          type: 'STRING',
          description:
            'HTTP/HTTPS URL of the file to download (.blend, .obj, .fbx, .zip, .png, etc.)',
        },
        filename: {
          type: 'STRING',
          description: 'Optional local filename for the downloaded file',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'add_blender_shader',
    behavior: 'NON_BLOCKING',
    description:
      'Adds a shader/material node in Blender GUI via the Shader Editor. Supports principled, emission, diffuse, glossy, and transparent shaders.',
    parameters: {
      type: 'OBJECT',
      properties: {
        shaderType: {
          type: 'STRING',
          enum: ['principled', 'emission', 'diffuse', 'glossy', 'transparent'],
          description: 'Type of shader to add',
        },
        color: {
          type: 'STRING',
          description: 'Base color as hex (e.g. #FF5733)',
        },
        strength: {
          type: 'NUMBER',
          description: 'Emission strength (for emission shaders)',
        },
      },
      required: ['shaderType'],
    },
  },
  {
    name: 'render_blender_scene',
    behavior: 'NON_BLOCKING',
    description: 'Renders the current Blender scene using F12 and saves the output image to disk.',
    parameters: {
      type: 'OBJECT',
      properties: {
        outputPath: {
          type: 'STRING',
          description: 'Path to save the rendered image',
        },
        format: {
          type: 'STRING',
          enum: ['png', 'jpeg', 'bmp'],
          description: 'Output image format',
        },
      },
    },
  },
  {
    name: 'click_element_on_screen',
    behavior: 'NON_BLOCKING',
    description:
      'Visually locates a UI element (button, menu, icon, text label) on the desktop by description and clicks it like a human. Works in any application including Blender, Chrome, Notepad, etc.',
    parameters: {
      type: 'OBJECT',
      properties: {
        description: {
          type: 'STRING',
          description:
            'Description of the element to click (e.g. "File menu", "Render button", "Add shader", "Import", "OK", "Close")',
        },
        containerTitle: {
          type: 'STRING',
          description: 'Optional window title to scope the search (e.g. "Blender", "Chrome")',
        },
        button: {
          type: 'STRING',
          enum: ['left', 'right', 'middle'],
          description: 'Mouse button to use',
        },
        double: {
          type: 'BOOLEAN',
          description: 'Perform double click if true',
        },
      },
      required: ['description'],
    },
  },
  {
    name: 'wait_for_element_on_screen',
    behavior: 'NON_BLOCKING',
    description:
      'Waits for a UI element to appear on screen (e.g. Blender finish loading, a download dialog, a render result). Polls until the element is found or timeout.',
    parameters: {
      type: 'OBJECT',
      properties: {
        description: {
          type: 'STRING',
          description: 'Description of the element to wait for',
        },
        timeoutMs: {
          type: 'INTEGER',
          description: 'Maximum wait time in milliseconds (default: 30000)',
        },
      },
      required: ['description'],
    },
  },
  {
    name: 'list_application_skills',
    behavior: 'NON_BLOCKING',
    description:
      'Discover installed application skills and their action names, parameter signatures, and dangerous-operation flags. Call before executing an unfamiliar skill.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'execute_application_skill',
    behavior: 'NON_BLOCKING',
    description:
      'Execute one advertised Windows, Office, Blender, Adobe, or OpenCode skill action. Use the exact action name and parameters returned by list_application_skills. Inspect success and verified before claiming completion.',
    parameters: {
      type: 'OBJECT',
      properties: {
        skillId: { type: 'STRING', description: 'Registered skill ID' },
        action: { type: 'STRING', description: 'Advertised action name' },
        paramsJson: {
          type: 'STRING',
          description: 'JSON object matching the advertised action parameters',
        },
      },
      required: ['skillId', 'action', 'paramsJson'],
    },
  },
  {
    name: 'screen_ocr',
    behavior: 'NON_BLOCKING',
    description:
      'Read the primary display with offline Windows OCR. Returns untrusted text and word/line bounds in physical desktop pixels. OCR match confidence is a heuristic, not a calibrated probability.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'read_screen_text',
    behavior: 'NON_BLOCKING',
    description:
      'Reads on-screen text from the current desktop. Returns all visible text matches with coordinates, useful for verifying what is displayed.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description:
            'Optional text to search for on screen (leave empty to read all visible text)',
        },
      },
    },
  },
];
// These actions deliver input to a point or the current keyboard focus.
// Semantic sessions must bind edits and activations to an observed control.
const unboundInputTools = new Set([
  'computer_use_click',
  'computer_use_mouse_move',
  'computer_use_mouse_move_smooth',
  'computer_use_mouse_drag',
  'computer_use_horizontal_scroll',
  'computer_use_type',
  'computer_use_key_state',
  'computer_use_hotkey',
  'press_key',
  'click_element_by_text',
  'click_element_on_screen',
]);

export const SEMANTIC_LIVE_TOOLS = LIVE_TOOL_DECLARATIONS.filter(
  (tool) => !unboundInputTools.has(tool.name),
);

const declarations = new Map(LIVE_TOOL_DECLARATIONS.map((tool) => [tool.name, tool]));
const aliases: Record<string, Record<string, string>> = {
  autonomous_goal: { max_iterations: 'maxIterations' },
  visual_goal: { max_iterations: 'maxIterations' },
  find_text_on_screen: { windowTitle: 'window_title', caseSensitive: 'case_sensitive' },
  click_element_by_text: { query: 'text' },
  computer_use_hotkey: { key: 'keys', hotkey: 'keys', chord: 'keys' },
  computer_use_screenshot: { windowTitle: 'window_title', title: 'window_title' },
  launch_application: { appName: 'app_name', app: 'app_name', name: 'app_name', args: 'arguments' },
  find_document: { name: 'query', directory: 'folder' },
  open_document: { file_path: 'path' },
  analyze_video: { file_path: 'path', maxFrames: 'max_frames' },
  transcribe_audio: { file_path: 'path' },
  read_document: { file_path: 'path', maxPages: 'max_pages' },
  switch_active_window: {
    title: 'window_title',
    query: 'window_title',
    appName: 'window_title',
    app: 'window_title',
  },
  maximize_window: {
    windowTitle: 'window_title',
    title: 'window_title',
    appName: 'window_title',
    app: 'window_title',
  },
  minimize_window: {
    windowTitle: 'window_title',
    title: 'window_title',
    appName: 'window_title',
    app: 'window_title',
  },
  restore_window: {
    windowTitle: 'window_title',
    title: 'window_title',
    appName: 'window_title',
    app: 'window_title',
  },
  close_window: {
    windowTitle: 'window_title',
    title: 'window_title',
    appName: 'window_title',
    app: 'window_title',
  },
  run_system_command: { cmd: 'command' },
  search_tab_content: { text: 'query', caseSensitive: 'case_sensitive' },
  tile_windows: {
    targetApp: 'target_app',
    target: 'target_app',
    app: 'target_app',
    windowTitles: 'window_titles',
    windows: 'window_titles',
    titles: 'window_titles',
    monitorIndex: 'monitor_index',
  },
  mouse_scroll: { app: 'target_app', window_title: 'target_app' },
};

function check(schema: ToolSchema, value: unknown, field: string, depth = 0): string | null {
  if (depth > 12) return 'Argument nesting exceeds the limit.';
  switch (schema.type) {
    case 'STRING':
      if (typeof value !== 'string' || value.length > 262144)
        return field + ' must be a bounded string.';
      if (schema.enum && !schema.enum.includes(value)) return field + ' has an unsupported value.';
      return null;
    case 'BOOLEAN':
      return typeof value === 'boolean' ? null : field + ' must be a boolean.';
    case 'INTEGER':
      return typeof value === 'number' && Number.isSafeInteger(value)
        ? null
        : field + ' must be a safe integer.';
    case 'NUMBER':
      return typeof value === 'number' && Number.isFinite(value)
        ? null
        : field + ' must be finite.';
    case 'ARRAY':
      if (!Array.isArray(value) || value.length > 256) return field + ' must be a bounded array.';
      if (schema.items)
        for (const element of value) {
          const error = check(schema.items, element, field, depth + 1);
          if (error) return error;
        }
      return null;
    case 'OBJECT': {
      if (!value || typeof value !== 'object' || Array.isArray(value))
        return field + ' must be an object.';
      const record = value as Record<string, unknown>;
      for (const key of schema.required ?? [])
        if (!Object.hasOwn(record, key)) return 'Missing required argument: ' + key;
      for (const [key, entry] of Object.entries(record)) {
        if (['__proto__', 'prototype', 'constructor'].includes(key)) return 'Unsafe argument key.';
        const child = schema.properties?.[key];
        if (schema.properties && !child) return 'Unknown argument: ' + key;
        if (child) {
          const error = check(child, entry, key, depth + 1);
          if (error) return error;
        }
      }
      return null;
    }
  }
}

export function validateLiveTool(
  name: string,
  args: unknown,
  semantic = false,
): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  if (semantic && unboundInputTools.has(name)) {
    return {
      ok: false,
      error:
        'This action has no bound control. Inspect the target and use a semantic action. For a Google Docs title use semantic_rename_google_doc. Report failure if the target cannot be verified.',
    };
  }
  const declaration = declarations.get(name);
  if (!declaration) return { ok: false, error: 'Unrecognized tool function.' };
  if (!args || typeof args !== 'object' || Array.isArray(args))
    return { ok: false, error: 'Tool arguments must be an object.' };
  if (JSON.stringify(args).length > 524288)
    return { ok: false, error: 'Tool arguments exceed the size limit.' };
  const normalized: Record<string, unknown> = Object.create(null);
  for (const [key, value] of Object.entries(args)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key))
      return { ok: false, error: 'Unsafe argument key.' };
    const canonical = aliases[name]?.[key] ?? key;
    if (Object.hasOwn(normalized, canonical))
      return { ok: false, error: 'Duplicate argument: ' + canonical };
    normalized[canonical] = value;
  }
  if (name === 'computer_use_hotkey' && typeof normalized.keys === 'string') {
    normalized.keys = normalized.keys
      .split('+')
      .map((key) => key.trim())
      .filter(Boolean);
  }
  // Compatibility for explicitly supplied SVG or formula lessons from older Live sessions.
  if (
    name === 'teach_visual_blackboard' &&
    normalized.design_request === undefined &&
    (typeof normalized.svg_markup === 'string' || typeof normalized.latex_formula === 'string')
  ) {
    normalized.design_request = normalized.title;
  }
  const error = check(
    declaration.parameters ?? { type: 'OBJECT', properties: {} },
    normalized,
    'args',
  );
  return error ? { ok: false, error } : { ok: true, args: normalized };
}
