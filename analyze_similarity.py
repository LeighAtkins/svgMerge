import os
import re
from difflib import SequenceMatcher
from collections import defaultdict

SVG_DIR = "openpaint-measurement-guides/measurement-guides"
files = [f for f in os.listdir(SVG_DIR) if f.endswith('.svg')]

def get_svg_content(filepath):
    with open(filepath, 'r') as f:
        content = f.read()
    # Extract just the <path> elements' 'd' attributes for a structural comparison,
    # ignoring styles or labels.
    paths = re.findall(r'<path[^>]*d="([^"]+)"', content)
    polygons = re.findall(r'<polygon[^>]*points="([^"]+)"', content)
    polylines = re.findall(r'<polyline[^>]*points="([^"]+)"', content)
    
    # Just grab a simplified footprint of the SVG for comparison
    return "".join(paths) + "".join(polygons) + "".join(polylines)

print("Analyzing SVGs for structural similarity...")
svg_contents = {}

# Group first by view (Front, Back, Side) as things that don't share a view rarely match.
views = {'Front': {}, 'Back': {}, 'Side': {}}

for f in files:
    parts = f.replace('.svg', '').split('_', 1)
    if len(parts) == 2 and parts[0] in views:
        view = parts[0]
        model = parts[1]
        filepath = os.path.join(SVG_DIR, f)
        views[view][model] = get_svg_content(filepath)

# Let's see what matches in the Front view
front_models = list(views['Front'].keys())

# We want to find a logical grouping, e.g. "CS1B-SRA" is the parent of "CS1B-SRA-HB-L", "CS1B-SRA-SB-L"
# A simple heuristic: Split the model name by '-'. 
# The first 2 parts (e.g., CS1B-RA) often define the base family.

families = defaultdict(list)
for model in front_models:
    parts = model.split('-')
    if len(parts) >= 2:
        family_name = f"{parts[0]}-{parts[1]}"
        families[family_name].append(model)
    else:
        families[model].append(model)

print("\nHierarchical Groups found based on naming conventions:")
for family, members in sorted(families.items()):
    if len(members) > 1:
        print(f"\nFamily: {family} ({len(members)} items)")
        for m in sorted(members):
            print(f"  - {m}")

# Let's compare similarity within a family
print("\n--- Similarity check for CS1B-SRA family ---")
if 'CS1B-SRA' in families:
    sra_members = families['CS1B-SRA']
    for i in range(len(sra_members)):
        for j in range(i + 1, len(sra_members)):
            m1 = sra_members[i]
            m2 = sra_members[j]
            c1 = views['Front'][m1]
            c2 = views['Front'][m2]
            ratio = SequenceMatcher(None, c1, c2).ratio()
            print(f"Similarity {m1} vs {m2}: {ratio:.2f}")

