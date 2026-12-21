import Clutter from 'gi://Clutter';
import St from 'gi://St';
import {displayChipText} from './unicodeNames.js';

export {displayChipText};

// Uses native St.Button.label for plain & inline modes (proven rock-solid on GNOME 45–51),
// and a vertical St.BoxLayout only for stacked numbers-below mode.
export function fillChip(chip, {showNumbers = true, below = true, number = 0, text = '', fontSize = 19} = {}) {
    const size = Math.max(14, Math.min(28, Number(fontSize) || 19));
    const numSize = Math.max(10, Math.round(size * 0.56));
    const hasNumber = showNumbers && number > 0;
    const shown = displayChipText(text);

    if (!hasNumber) {
        chip.add_style_class_name('ahp-chip-plain');
        chip.label = shown;
        return;
    }

    if (!below) {
        chip.add_style_class_name('ahp-chip-inline');
        chip.label = `${number} ${shown}`;
        return;
    }

    chip.add_style_class_name('ahp-chip-below');
    const props = {x_align: Clutter.ActorAlign.CENTER};
    if (Clutter.Orientation?.VERTICAL !== undefined)
        props.orientation = Clutter.Orientation.VERTICAL;
    else
        props.vertical = true;
    const box = new St.BoxLayout(props);
    box.add_child(new St.Label({
        text: shown,
        style_class: 'ahp-chip-char',
        style: `font-size: ${size}px;`,
        x_align: Clutter.ActorAlign.CENTER,
    }));
    box.add_child(new St.Label({
        text: String(number),
        style_class: 'ahp-chip-number',
        style: `font-size: ${numSize}px;`,
        x_align: Clutter.ActorAlign.CENTER,
    }));
    chip.set_child(box);
}
