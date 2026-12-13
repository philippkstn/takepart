/**
 * Apps Script für die TakePart-Seitenleiste in Google Slides. Wer sie nutzen will, fügt es
 * einmal je Präsentation unter „Erweiterungen → Apps Script“ ein (kein Marketplace, keine
 * Freigabe durch Google nötig). Es legt das Menü „TakePart“ an und zeigt eine Seitenleiste,
 * die `/office/google.html` dieser Installation einbettet; die reicht Aufrufe per postMessage
 * an das Script weiter (`office/google/bridge.ts`) – nur die Funktionen aus `ALLOWED`.
 *
 * Platzhalter (`placeholder.ts`): Alternativtext `takepart:<Präsentation>:<Folie>` am Rahmen
 * und ein Link in den Editor im Hinweis – beides überlebt den PPTX-Export, über den TakePart
 * abgleicht. Die Adresse der Installation steht fest im Script (`ORIGIN`).
 */
export function googleAppsScript(origin: string): string {
  const o = JSON.stringify(origin);
  return `/** @OnlyCurrentDoc */
/**
 * TakePart für Google Slides – Seitenleiste zum Schicken und für Live-Folien.
 * Erzeugt von ${origin}. Einmal je Präsentation unter Erweiterungen → Apps Script einfügen,
 * speichern, die Präsentation neu laden: Menü „TakePart“ → „Seitenleiste öffnen“.
 */
var ORIGIN = ${o};
var ALLOWED = ['takepartInfo', 'takepartGetLink', 'takepartSetLink', 'takepartSelected', 'takepartInsert', 'takepartUpdate'];
var ORANGE = '#cc4521';

function onOpen() {
  SlidesApp.getUi().createMenu('TakePart').addItem('Seitenleiste öffnen', 'takepartSidebar').addToUi();
}

function onInstall() {
  onOpen();
}

function takepartSidebar() {
  var html =
    '<!DOCTYPE html><html><head><base target="_blank"><style>html,body{margin:0;height:100%;overflow:hidden}' +
    'iframe{border:0;width:100%;height:100%;display:block}</style></head><body>' +
    '<iframe id="tp" src="' + ORIGIN + '/office/google.html" allow="clipboard-write"></iframe>' +
    '<script>' +
    'var ORIGIN=' + JSON.stringify(ORIGIN) + ',ALLOWED=' + JSON.stringify(ALLOWED) + ',frame=document.getElementById("tp");' +
    'window.addEventListener("message",function(e){' +
    'if(e.origin!==ORIGIN||e.source!==frame.contentWindow)return;var m=e.data;' +
    'if(!m||m.takepart!==1||ALLOWED.indexOf(m.fn)<0)return;' +
    'var reply=function(r){frame.contentWindow.postMessage(r,ORIGIN);};' +
    'google.script.run.withSuccessHandler(function(res){reply({takepart:1,id:m.id,result:res===undefined?null:res});})' +
    '.withFailureHandler(function(err){reply({takepart:1,id:m.id,error:String(err&&err.message||err)});})' +
    '[m.fn].apply(null,m.args||[]);});' +
    '</script></body></html>';
  SlidesApp.getUi().showSidebar(HtmlService.createHtmlOutput(html).setTitle('TakePart'));
}

/** Kennung und Adresse dieser Präsentation */
function takepartInfo() {
  var p = SlidesApp.getActivePresentation();
  return { id: p.getId(), title: p.getName() };
}

/** Verbundene TakePart-Präsentation (nur Adresse + ID, nie ein Zugangsschlüssel) */
function takepartGetLink() {
  var value = PropertiesService.getDocumentProperties().getProperty('takepart');
  return value ? JSON.parse(value) : null;
}

function takepartSetLink(value) {
  var props = PropertiesService.getDocumentProperties();
  if (value) props.setProperty('takepart', JSON.stringify({ origin: String(value.origin), id: Number(value.id) }));
  else props.deleteProperty('takepart');
  return true;
}

function marker_(slide) {
  var elements = slide.getPageElements();
  for (var i = 0; i < elements.length; i++) {
    var d = elements[i].getDescription();
    if (d && /^takepart:\\d+:\\d+$/.test(d)) return d.slice(9);
  }
  return null;
}

/** Ausgewählte Folie: Kennung und Platzhalter (z. B. "12:345") */
function takepartSelected() {
  var page = SlidesApp.getActivePresentation().getSelection().getCurrentPage();
  if (!page || page.getPageType() !== SlidesApp.PageType.SLIDE) return null;
  var slide = page.asSlide();
  return { hostId: slide.getObjectId(), value: marker_(slide) };
}

function draw_(slide, item, w, h) {
  var pad = w * 0.06;
  var frame = slide.insertShape(SlidesApp.ShapeType.ROUND_RECTANGLE, pad, pad, w - 2 * pad, h - 2 * pad);
  frame.getFill().setTransparent();
  frame.getBorder().setWeight(2).setDashStyle(SlidesApp.DashStyle.DASH).getLineFill().setSolidFill(ORANGE);
  frame.setTitle('TakePart-Platzhalter').setDescription('takepart:' + item.value);

  var inner = pad * 2;
  var kind = slide.insertTextBox(item.kind, inner, h * 0.22, w - 2 * inner, 32);
  kind.setTitle('takepart-kind');
  kind.getText().getTextStyle().setFontSize(18).setBold(true).setForegroundColor(ORANGE);

  var title = slide.insertTextBox(item.title, inner, h * 0.22 + 44, w - 2 * inner, h * 0.3);
  title.setTitle('takepart-title');
  title.getText().getTextStyle().setFontSize(item.title.length > 90 ? 24 : 32).setBold(true);

  var hint = slide.insertTextBox(item.hint + ' In TakePart öffnen', inner, h - pad - 70, w - 2 * inner, 44);
  hint.setTitle('takepart-hint');
  var text = hint.getText();
  text.getTextStyle().setFontSize(12).setForegroundColor('#6b6b6b');
  var link = text.getRange(item.hint.length + 1, text.asString().length - 1);
  link.getTextStyle().setLinkUrl(item.link).setForegroundColor(ORANGE);

  // Kennung als Text: steht im PDF (PDF-Import, „Folienbilder aktualisieren“ ohne PPTX)
  var code = slide.insertTextBox(item.code, w - inner - 190, h - pad - 28, 190, 20);
  code.setTitle('takepart-code');
  code.getText().getTextStyle().setFontSize(9).setForegroundColor('#8a8a8a');
  code.getText().getParagraphStyle().setParagraphAlignment(SlidesApp.ParagraphAlignment.END);
}

/** Platzhalter hinter der ausgewählten Folie einfügen (ohne Auswahl am Ende) */
function takepartInsert(items) {
  var p = SlidesApp.getActivePresentation();
  var slides = p.getSlides();
  var at = slides.length;
  var page = p.getSelection().getCurrentPage();
  if (page) {
    for (var i = 0; i < slides.length; i++) if (slides[i].getObjectId() === page.getObjectId()) at = i + 1;
  }
  var w = p.getPageWidth();
  var h = p.getPageHeight();
  var ids = [];
  for (var k = 0; k < items.length; k++) {
    var slide = p.insertSlide(at + k, SlidesApp.PredefinedLayout.BLANK);
    draw_(slide, items[k], w, h);
    ids.push(slide.getObjectId());
  }
  if (ids.length) p.getSlideById(ids[0]).selectAsCurrentPage();
  return ids;
}

/** Art und Überschrift eines Platzhalters an die geänderte Folie anpassen */
function takepartUpdate(hostId, item) {
  var slide = SlidesApp.getActivePresentation().getSlideById(hostId);
  if (!slide) return false;
  var elements = slide.getPageElements();
  for (var i = 0; i < elements.length; i++) {
    var t = elements[i].getTitle();
    if (t === 'takepart-title') elements[i].asShape().getText().setText(item.title);
    if (t === 'takepart-kind') elements[i].asShape().getText().setText(item.kind);
  }
  return true;
}
`;
}
