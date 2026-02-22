// Create a specialized animater function for SVGs

function animateSvgTransition(oldSvgContainer, newSvgText) {
    // 1. Parse the new SVG text into a temporary DOM element
    const tempDiv = document.createElement('div');
    tempDiv.innerHTML = newSvgText;
    const newSvg = tempDiv.querySelector('svg');
    const oldSvg = oldSvgContainer.querySelector('svg');

    if (!oldSvg || !newSvg) {
        // Fallback if no SVG is present
        oldSvgContainer.innerHTML = newSvgText;
        return;
    }

    // 2. Identify corresponding elements based on their tag, ID, or class
    // For this use case, we will try to match by ID first, then by matching paths/shapes.
    
    // A simplified approach: Since these SVGs are fundamentally similar in structure,
    // we can try to find elements with matching classes/fills/strokes or IDs and
    // animate their `d` attributes (for paths) or points (for polylines/polygons) or sizes.
    
    const transitionDuration = 800; // ms
    
    // Helper to get a unique key for matching elements
    function getElementKey(el, index) {
        if (el.id) return `id-${el.id}`;
        // Fallback: use tag name + class + index
        const className = el.className.baseVal || el.className;
        return `tag-${el.tagName}-class-${className}-idx-${index}`;
    }

    const newElements = Array.from(newSvg.querySelectorAll('*'));
    const oldElements = Array.from(oldSvg.querySelectorAll('*'));

    const newElementsMap = new Map();
    newElements.forEach((el, index) => newElementsMap.set(getElementKey(el, index), el));

    // Handle viewbox transition
    const oldViewBox = oldSvg.getAttribute('viewBox');
    const newViewBox = newSvg.getAttribute('viewBox');
    if (oldViewBox && newViewBox && oldViewBox !== newViewBox) {
        // Simple string replacement for viewBox for now, CSS transition doesn't easily handle viewBox natively in all browsers
        oldSvg.setAttribute('viewBox', newViewBox);
    }
    
    // Add CSS transition rules to the old SVG elements initially
    oldSvg.style.transition = `opacity ${transitionDuration}ms ease-in-out`;
    oldElements.forEach(el => {
        el.style.transition = `opacity ${transitionDuration}ms ease-in-out, transform ${transitionDuration}ms ease-in-out`;
    });

    const matchedOldElements = new Set();

    oldElements.forEach((oldEl, index) => {
        const key = getElementKey(oldEl, index);
        const newEl = newElementsMap.get(key);

        if (newEl) {
            matchedOldElements.add(key);
            
            // Animate Attributes
            // Note: SVG SMIL or CSS doesn't always interpolate `d` paths perfectly if the number of points changes.
            // For simple morphing, replacing the `d` attribute with a CSS transition *can* work in modern browsers
            // if the paths are compatible, otherwise it snaps. 
            // Better to use a dedicated morphing library like Flubber or GSAP MorphSVG for deep architectural morphs,
            // but for simple dimensional changes, CSS transitions on attributes often suffice.

            ['d', 'points', 'x', 'y', 'width', 'height', 'cx', 'cy', 'r', 'transform'].forEach(attr => {
                const nav = newEl.getAttribute(attr);
                const oav = oldEl.getAttribute(attr);
                if (nav !== null && nav !== oav) {
                    oldEl.setAttribute(attr, nav);
                }
            });

        } else {
            // Element exists in old, but not in new -> Fade out and remove
            oldEl.style.opacity = '0';
            setTimeout(() => {
                if (oldEl.parentNode) oldEl.parentNode.removeChild(oldEl);
            }, transitionDuration);
        }
    });

    // Add new elements that weren't in the old SVG
    newElements.forEach((newEl, index) => {
        const key = getElementKey(newEl, index);
        if (!matchedOldElements.has(key)) {
            // It's a brand new element. We need to append it.
            // To animate it in, start it at opacity 0.
            const clone = newEl.cloneNode(true);
            clone.style.opacity = '0';
            clone.style.transition = `opacity ${transitionDuration}ms ease-in-out`;
            
            // Where to append? Best guess is the root SVG if we can't find its identical parent structure
            // In a perfectly structured identical tree, we'd recursively append to parents.
            // For now, append to the root.
             if (newEl.parentNode && newEl.parentNode.tagName !== 'svg') {
                  const parentKey = getElementKey(newEl.parentNode, -1); // approximate parent
                  const oldParent = oldSvg.querySelector(`[id="${newEl.parentNode.id}"]`) || oldSvg;
                  oldParent.appendChild(clone);
             } else {
                 oldSvg.appendChild(clone);
             }
            
            // Trigger reflow
            void clone.offsetWidth;
            clone.style.opacity = '1';
        }
    });
    
    // Cleanup temporary div is automatic when function exits
}
